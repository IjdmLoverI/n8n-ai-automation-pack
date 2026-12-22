// Docker health check: healthy once the demo has imported and published every workflow and n8n answers.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { runtimeDir } from '../src/harness/paths.ts'

const n8nPort = process.env.N8N_PORT ?? '5679'
const mockPort = process.env.MOCK_PORT ?? '3202'

async function ok(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(4000) })).ok
  } catch {
    return false
  }
}

const ready =
  existsSync(join(runtimeDir('demo'), 'ready')) &&
  (await ok(`http://127.0.0.1:${n8nPort}/healthz/readiness`)) &&
  (await ok(`http://127.0.0.1:${mockPort}/health`))
process.exit(ready ? 0 : 1)
