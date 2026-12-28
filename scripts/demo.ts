// npm run demo: mocks + n8n with every workflow imported and active, until Ctrl+C.
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, runtimeDir } from '../src/harness/paths.ts'
import { startStack } from '../src/harness/stack.ts'
import { SAMPLES_BY_WORKFLOW } from '../src/samples/index.ts'

const envFile = join(ROOT, '.env')
if (existsSync(envFile)) process.loadEnvFile(envFile)
rmSync(join(runtimeDir('demo'), 'ready'), { force: true })

const stack = await startStack('demo', { log: (line) => console.log(`[demo] ${line}`) })
const { settings, mocks } = stack

// Two sample invoices wait in the mock mailbox; the scheduled poll (or "check now") picks them up.
function deliverSampleInvoices(): void {
  for (const name of ['deliver-valid-invoice', 'deliver-invoice-with-wrong-total']) {
    mocks.services.mail.deliver({ mailbox: 'invoices', ...(SAMPLES_BY_WORKFLOW['02-invoice-inbox']?.[name] as object) })
  }
}
deliverSampleInvoices()

// A public demo can reset what strangers left in the mock services every N minutes (0 = never).
const resetMinutes = Number(process.env.DEMO_RESET_MINUTES ?? 0)
const resetTimer =
  resetMinutes > 0
    ? setInterval(() => {
        mocks.recorder.reset()
        for (const service of Object.values(mocks.services)) service.reset()
        deliverSampleInvoices()
        console.log('[demo] reset the mock services')
      }, resetMinutes * 60_000)
    : undefined

// The Docker health check waits for this file: it exists only when everything is imported and published.
writeFileSync(join(runtimeDir('demo'), 'ready'), new Date().toISOString())

const n8n = settings.n8nUrl
console.log(`
n8n editor      ${n8n}   (sign in: ${settings.owner.email} / ${settings.owner.password})
Mock inspector  ${mocks.url}/__inspector/
Hosted form     ${n8n}/form/lead-form

Try it:
  curl -X POST ${n8n}/webhook/lead-capture -H "content-type: application/json" -d @samples/01-lead-capture/hot-lead.json
  curl -X POST ${n8n}/webhook/invoice-inbox/check -H "x-webhook-key: ${settings.demo.tokens.webhook}"
  curl -X POST ${n8n}/webhook/support-ticket -H "x-webhook-key: ${settings.demo.tokens.webhook}" -H "content-type: application/json" -d @samples/03-support-triage/billing-en.json
  curl -X POST ${n8n}/webhook/ads-report/run -H "x-webhook-key: ${settings.demo.tokens.webhook}" -H "content-type: application/json" -d @samples/04-ads-report/run-for-date.json

Press Ctrl+C to stop.`)

let stopping = false
async function shutdown(): Promise<void> {
  if (stopping) return
  stopping = true
  clearInterval(resetTimer)
  console.log('\n[demo] stopping n8n and the mocks')
  await stack.stop()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
