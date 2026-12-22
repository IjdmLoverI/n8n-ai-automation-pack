import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadDemoConfig, type DemoConfig } from '../shared/demo-config.ts'
import { asRecord, json, parseBody, PayloadTooLargeError, readBody, send, text, type MockResponse } from './http.ts'
import { cleanHeaders, Recorder, redactPath, SERVICES, type ServiceName } from './recorder.ts'
import type { MockService } from './service.ts'
import { createCrmService } from './services/crm.ts'
import { createLlmService } from './services/llm.ts'
import { createMailService } from './services/mail.ts'
import { createMetaAdsService } from './services/meta-ads.ts'
import { createSheetsService } from './services/sheets.ts'
import { createSlackService } from './services/slack.ts'
import { createTelegramService } from './services/telegram.ts'

const INSPECTOR_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'inspector')
const STATIC_FILES: Record<string, string> = {
  '/__inspector': 'index.html',
  '/__inspector/': 'index.html',
  '/__inspector/app.js': 'app.js',
  '/__inspector/styles.css': 'styles.css',
}
const CONTENT_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
}

export interface MockServer {
  server: Server
  recorder: Recorder
  services: Services
  config: DemoConfig
  url: string
  close: () => Promise<void>
}

export function createServices(config: DemoConfig) {
  const { tokens } = config
  return {
    crm: createCrmService(tokens.crm),
    sheets: createSheetsService(tokens.sheets, config.spreadsheetId),
    slack: createSlackService(tokens.slackBot, tokens.slackWebhookPath),
    telegram: createTelegramService(tokens.telegram, [config.telegramChatId]),
    meta: createMetaAdsService(tokens.meta, config.metaAdAccountId),
    mail: createMailService(tokens.mail),
    llm: createLlmService({ anthropic: tokens.anthropic, openai: tokens.openai }),
  } satisfies Record<ServiceName, MockService>
}

export type Services = ReturnType<typeof createServices>

function summarize(response: MockResponse): unknown {
  if (response.events) return { stream: response.events.join('').slice(0, 4000) }
  if (Buffer.isBuffer(response.body)) return `<binary ${response.body.length} bytes>`
  return response.body
}

export async function startMockServer(options: { port?: number; host?: string; config?: DemoConfig } = {}): Promise<MockServer> {
  const config = options.config ?? loadDemoConfig()
  const recorder = new Recorder()
  const services = createServices(config)

  async function inspectorApi(method: string, path: string, query: URLSearchParams, body: unknown): Promise<MockResponse> {
    if (method === 'GET' && path === '/requests') {
      return json(200, {
        lastSeq: recorder.lastSeq,
        requests: recorder.list({ service: query.get('service') ?? undefined, since: Number(query.get('since') ?? 0) }),
      })
    }
    if (method === 'GET' && path === '/state') {
      const state = Object.fromEntries(SERVICES.map((name) => [name, services[name].snapshot()]))
      return json(200, { lastSeq: recorder.lastSeq, faults: recorder.listFaults(), services: state })
    }
    if (method === 'POST' && path === '/reset') {
      recorder.reset()
      for (const service of Object.values(services)) service.reset()
      return json(200, { ok: true })
    }
    if (path === '/faults') {
      if (method === 'GET') return json(200, { faults: recorder.listFaults() })
      if (method === 'DELETE') {
        recorder.clearFaults()
        return json(200, { ok: true })
      }
      if (method === 'POST') {
        const input = asRecord(body)
        const service = String(input.service ?? '') as ServiceName
        if (!SERVICES.includes(service)) return json(400, { error: `service must be one of ${SERVICES.join(', ')}` })
        const status = input.status === 'reset' ? 'reset' : Number(input.status ?? 503)
        const fault = recorder.addFault({
          service,
          status,
          method: typeof input.method === 'string' ? input.method : undefined,
          pathIncludes: typeof input.pathIncludes === 'string' ? input.pathIncludes : undefined,
          body: input.body,
          times: Number(input.times ?? 1),
        })
        return json(201, fault)
      }
    }
    return json(404, { error: 'not_found' })
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = Date.now()
    const url = new URL(req.url ?? '/', 'http://localhost')
    const method = (req.method ?? 'GET').toUpperCase()

    if (url.pathname === '/' || url.pathname === '/health') {
      if (url.pathname === '/') {
        res.writeHead(302, { location: '/__inspector/' })
        res.end()
        return
      }
      send(res, json(200, { ok: true, mode: 'demo', services: SERVICES }))
      return
    }

    const staticFile = STATIC_FILES[url.pathname]
    if (staticFile && method === 'GET') {
      const content = await readFile(join(INSPECTOR_DIR, staticFile), 'utf8')
      send(res, text(200, content, CONTENT_TYPES[staticFile.split('.').pop() ?? 'html']))
      return
    }

    let raw: Buffer
    try {
      raw = await readBody(req)
    } catch (error) {
      if (!(error instanceof PayloadTooLargeError)) throw error
      send(res, json(413, { error: 'payload_too_large', message: error.message }))
      req.resume()
      return
    }
    const body = parseBody(raw, req.headers['content-type'])

    if (url.pathname.startsWith('/__inspector/api/')) {
      send(res, await inspectorApi(method, url.pathname.slice('/__inspector/api'.length), url.searchParams, body))
      return
    }

    const service = (Object.values(services) as MockService[]).find((s) => url.pathname === s.prefix || url.pathname.startsWith(`${s.prefix}/`))
    if (!service) {
      send(res, json(404, { error: 'unknown_service', path: url.pathname, services: SERVICES }))
      return
    }

    const subPath = url.pathname.slice(service.prefix.length) || '/'
    const request = { method, path: subPath, query: url.searchParams, headers: req.headers, rawBody: raw, body }
    const base = {
      service: service.name,
      method,
      path: redactPath(service.name, subPath),
      query: Object.fromEntries(url.searchParams),
      headers: cleanHeaders(req.headers),
      body: body === undefined ? null : body,
    }

    const fault = recorder.takeFault(service.name, method, subPath)
    if (fault?.status === 'reset') {
      recorder.record({ ...base, status: 0, response: null, fault: `connection reset (fault #${fault.id})`, durationMs: Date.now() - started })
      req.socket.destroy()
      return
    }
    let response: MockResponse
    if (fault) {
      response = json(fault.status as number, fault.body ?? { error: 'injected_fault', status: fault.status })
    } else {
      response = service.authorize?.(request) ?? (await service.router.handle(request))
    }
    recorder.record({
      ...base,
      status: response.status,
      response: summarize(response),
      fault: fault ? `injected ${fault.status} (fault #${fault.id})` : undefined,
      durationMs: Date.now() - started,
    })
    send(res, response)
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      console.error('[mocks] unhandled error', error)
      if (!res.headersSent) send(res, json(500, { error: 'mock_server_error', message: String(error) }))
      else res.end()
    })
  })

  const port = options.port ?? config.mockPort
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, options.host ?? process.env.BIND_HOST ?? '127.0.0.1', () => resolve())
  })
  const address = server.address()
  const actualPort = typeof address === 'object' && address ? address.port : port

  return {
    server,
    recorder,
    services,
    config,
    url: `http://127.0.0.1:${actualPort}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}
