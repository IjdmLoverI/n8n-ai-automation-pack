import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startMockServer, type MockServer } from '../mocks/server.ts'
import { WORKFLOW_CATALOG } from '../workflows/index.ts'
import { demoCredentials } from './credentials.ts'
import { loadHarnessSettings, n8nProcessEnv, type HarnessSettings } from './env.ts'
import { N8nPublicApi, N8nRestSession } from './n8n-api.ts'
import { runN8nCliOrThrow, startN8n, type RunningN8n } from './n8n-process.ts'
import { runtimeDir, WORKFLOWS_DIR, type StackMode } from './paths.ts'

export interface Stack {
  settings: HarnessSettings
  mocks: MockServer
  n8n: RunningN8n
  api: N8nPublicApi
  apiKey: string
  authCookie: string
  stop: () => Promise<void>
}

interface StackState {
  apiKey?: string
}

function readState(file: string): StackState {
  if (!existsSync(file)) return {}
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as StackState
  } catch {
    return {}
  }
}

/**
 * Starts the mocks and n8n, signs in (creating the owner on first run), makes sure an API key exists,
 * imports credentials and workflows with the n8n CLI and activates the workflows.
 */
export async function startStack(mode: StackMode, options: { log?: (line: string) => void; echoN8n?: boolean } = {}): Promise<Stack> {
  const log = options.log ?? (() => undefined)
  const settings = loadHarnessSettings(mode)
  const dir = runtimeDir(mode)
  mkdirSync(dir, { recursive: true })
  const env = n8nProcessEnv(settings)

  const mocks = await startMockServer({ config: settings.demo })
  log(`mock services on ${mocks.url} (inspector ${mocks.url}/__inspector/)`)

  let n8n: RunningN8n | undefined
  try {
    log('starting n8n (the first start runs database migrations and can take a minute)')
    n8n = await startN8n({ env, url: settings.n8nUrl, logDir: dir, echo: options.echoN8n })
    log(`n8n is up on ${settings.n8nUrl}`)

    const session = new N8nRestSession(settings.n8nUrl)
    const owner = await session.ensureOwner(settings.owner)
    log(owner === 'created' ? `created the local owner ${settings.owner.email}` : `signed in as ${settings.owner.email}`)

    const stateFile = join(dir, 'state.json')
    const state = readState(stateFile)
    let apiKey = state.apiKey ?? ''
    if (!apiKey || !(await new N8nPublicApi(settings.n8nUrl, apiKey).isValid())) {
      // n8n refuses a second key with the same label, and an older key can outlive state.json (a deleted
      // .runtime/ folder, a restored database), so every new key gets its own label.
      apiKey = await session.createApiKey(`automation-pack-${mode}-${new Date().toISOString()}`)
      writeFileSync(stateFile, JSON.stringify({ apiKey }, null, 2))
      log('created an n8n API key for the harness and the error workflow')
    }
    const api = new N8nPublicApi(settings.n8nUrl, apiKey)

    for (const entry of WORKFLOW_CATALOG) await api.unpublish(entry.id)

    const credentialsFile = join(dir, 'credentials.json')
    writeFileSync(credentialsFile, JSON.stringify(demoCredentials(settings, apiKey), null, 2))
    try {
      await runN8nCliOrThrow(['import:credentials', `--input=${credentialsFile}`], env)
    } finally {
      rmSync(credentialsFile, { force: true })
    }
    log('imported demo credentials (n8n import:credentials)')
    await runN8nCliOrThrow(['import:workflow', '--separate', `--input=${WORKFLOWS_DIR}`], env)
    log(`imported ${WORKFLOW_CATALOG.length} workflows (n8n import:workflow)`)

    // n8n 2.x runs only published workflows, the error workflow included.
    for (const entry of WORKFLOW_CATALOG) await api.publish(entry.id)
    log('published (activated) all workflows')

    const running = n8n
    return {
      settings,
      mocks,
      n8n: running,
      api,
      apiKey,
      authCookie: session.authCookie,
      stop: async () => {
        await running.stop()
        await mocks.close()
      },
    }
  } catch (error) {
    await n8n?.stop()
    await mocks.close()
    throw error
  }
}
