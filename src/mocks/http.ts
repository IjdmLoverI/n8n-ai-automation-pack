import type { IncomingMessage, ServerResponse } from 'node:http'

export interface MockRequest {
  method: string
  /** Path relative to the service prefix, always starting with "/". */
  path: string
  query: URLSearchParams
  headers: IncomingMessage['headers']
  rawBody: Buffer
  body: unknown
  params: Record<string, string>
}

export interface MockResponse {
  status: number
  headers?: Record<string, string>
  /** Objects are sent as JSON, strings as text, Buffers as-is. */
  body?: unknown
  /** Server-sent events written in order, for streaming LLM responses. */
  events?: string[]
}

export type Handler = (req: MockRequest) => MockResponse | Promise<MockResponse>

interface Route {
  method: string
  pattern: RegExp
  keys: string[]
  handler: Handler
}

/** Minimal router: `:name` matches one path segment, `*name` matches the rest. */
export class Router {
  private readonly routes: Route[] = []

  on(method: string, path: string, handler: Handler): this {
    const keys: string[] = []
    const source = path
      .split('/')
      .map((segment) => {
        if (segment.startsWith(':')) {
          keys.push(segment.slice(1))
          return '([^/]+)'
        }
        if (segment.startsWith('*')) {
          keys.push(segment.slice(1))
          return '(.+)'
        }
        return segment.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      })
      .join('/')
    this.routes.push({ method, pattern: new RegExp(`^${source}$`), keys, handler })
    return this
  }

  get(path: string, handler: Handler): this {
    return this.on('GET', path, handler)
  }

  post(path: string, handler: Handler): this {
    return this.on('POST', path, handler)
  }

  put(path: string, handler: Handler): this {
    return this.on('PUT', path, handler)
  }

  patch(path: string, handler: Handler): this {
    return this.on('PATCH', path, handler)
  }

  delete(path: string, handler: Handler): this {
    return this.on('DELETE', path, handler)
  }

  async handle(req: Omit<MockRequest, 'params'>): Promise<MockResponse> {
    let pathMatched = false
    for (const route of this.routes) {
      const match = route.pattern.exec(req.path)
      if (!match) continue
      pathMatched = true
      if (route.method !== req.method) continue
      const params: Record<string, string> = {}
      route.keys.forEach((key, index) => {
        params[key] = decodeURIComponent(match[index + 1] ?? '')
      })
      return route.handler({ ...req, params })
    }
    return pathMatched
      ? json(405, { error: 'method_not_allowed', method: req.method, path: req.path })
      : json(404, { error: 'not_found', path: req.path })
  }
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): MockResponse {
  return { status, body, headers: { 'content-type': 'application/json; charset=utf-8', ...headers } }
}

export function text(status: number, body: string, contentType = 'text/plain; charset=utf-8'): MockResponse {
  return { status, body, headers: { 'content-type': contentType } }
}

/** Largest request body the mock server reads. Stops a stranger on a public demo from filling its memory. */
export const MAX_BODY_BYTES = Number(process.env.MOCK_MAX_BODY_BYTES ?? 1_000_000)

export class PayloadTooLargeError extends Error {}

export async function readBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > maxBytes) throw new PayloadTooLargeError(`request body is larger than ${maxBytes} bytes`)
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

export function parseBody(raw: Buffer, contentType: string | undefined): unknown {
  if (raw.length === 0) return undefined
  const textBody = raw.toString('utf8')
  if (contentType?.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(textBody))
  }
  if (contentType?.includes('application/json') || /^[[{]/.test(textBody.trim())) {
    try {
      return JSON.parse(textBody)
    } catch {
      return textBody
    }
  }
  return textBody
}

export function send(res: ServerResponse, response: MockResponse): void {
  const headers = { ...response.headers }
  if (response.events) {
    res.writeHead(response.status, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      ...headers,
    })
    for (const event of response.events) res.write(event)
    res.end()
    return
  }
  let payload: string | Buffer = ''
  if (Buffer.isBuffer(response.body)) payload = response.body
  else if (typeof response.body === 'string') payload = response.body
  else if (response.body !== undefined) {
    payload = JSON.stringify(response.body)
    headers['content-type'] ??= 'application/json; charset=utf-8'
  }
  res.writeHead(response.status, headers)
  res.end(payload)
}

export function bearerToken(headers: IncomingMessage['headers']): string | undefined {
  const value = headers.authorization
  if (!value) return undefined
  const match = /^Bearer\s+(.+)$/i.exec(value)
  return match?.[1]?.trim()
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}
