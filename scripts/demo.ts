// npm run demo: mocks + n8n with every workflow imported and active, until Ctrl+C.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from '../src/harness/paths.ts'
import { startStack } from '../src/harness/stack.ts'
import { SAMPLES_BY_WORKFLOW } from '../src/samples/index.ts'

const envFile = join(ROOT, '.env')
if (existsSync(envFile)) process.loadEnvFile(envFile)

const stack = await startStack('demo', { log: (line) => console.log(`[demo] ${line}`) })
const { settings, mocks } = stack

// Two sample invoices wait in the mock mailbox; the scheduled poll (or "check now") picks them up.
for (const name of ['deliver-valid-invoice', 'deliver-invoice-with-wrong-total']) {
  mocks.services.mail.deliver({ mailbox: 'invoices', ...(SAMPLES_BY_WORKFLOW['02-invoice-inbox']?.[name] as object) })
}

const n8n = settings.n8nUrl
console.log(`
n8n editor      ${n8n}   (sign in: ${settings.owner.email} / see N8N_OWNER_PASSWORD in .env.example)
Mock inspector  ${mocks.url}/__inspector/
Hosted form     ${n8n}/form/lead-form

Try it:
  curl -X POST ${n8n}/webhook/lead-capture -H "content-type: application/json" -d @samples/01-lead-capture/hot-lead.json
  curl -X POST ${n8n}/webhook/invoice-inbox/check
  curl -X POST ${n8n}/webhook/support-ticket -H "content-type: application/json" -d @samples/03-support-triage/billing-en.json
  curl -X POST ${n8n}/webhook/ads-report/run -H "content-type: application/json" -d @samples/04-ads-report/run-for-date.json

Press Ctrl+C to stop.`)

let stopping = false
async function shutdown(): Promise<void> {
  if (stopping) return
  stopping = true
  console.log('\n[demo] stopping n8n and the mocks')
  await stack.stop()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
