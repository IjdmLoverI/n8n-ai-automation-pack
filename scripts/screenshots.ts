// npm run screenshots: starts the demo stack, runs sample traffic through every workflow and saves
// screenshots of the n8n editor, an execution and the mock inspector to docs/screenshots/.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { ROOT } from '../src/harness/paths.ts'
import { startStack } from '../src/harness/stack.ts'
import { SAMPLE_PAYLOADS } from '../src/samples/payloads.ts'
import { WORKFLOW_CATALOG, WORKFLOW_IDS } from '../src/workflows/index.ts'

const OUT = join(ROOT, 'docs', 'screenshots')
mkdirSync(OUT, { recursive: true })

const stack = await startStack('demo', { log: (line) => console.log(`[shots] ${line}`) })
const n8n = stack.settings.n8nUrl
const mockUrl = stack.mocks.url

async function post(path: string, body: unknown = {}) {
  const res = await fetch(`${n8n}/webhook/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-webhook-key': stack.settings.demo.tokens.webhook }, body: JSON.stringify(body) })
  return { status: res.status, text: await res.text() }
}

async function until<T>(label: string, check: () => T | undefined | false | Promise<T | undefined | false>, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error(`timed out waiting for ${label}`)
}

async function hideToasts(page: Page) {
  await page.addStyleTag({ content: '.el-notification, [data-test-id="toast"], .n8n-toast { display: none !important; }' }).catch(() => undefined)
  for (let i = 0; i < 3; i++) await page.keyboard.press('Escape')
}

try {
  // Sample traffic so the canvas, the executions list and the inspector have something to show.
  const { mail, slack } = stack.mocks.services
  await post('lead-capture', SAMPLE_PAYLOADS.leadHot)
  await post('lead-capture', SAMPLE_PAYLOADS.leadSpam)
  mail.deliver({ mailbox: 'invoices', from: 'billing@brightloom-supply.test', subject: 'Invoice INV-2026-0412', attachments: [{ sampleInvoice: 'brightloom' }] })
  mail.deliver({ mailbox: 'invoices', from: 'invoices@kestrel-hosting.test', subject: 'Your November invoice', attachments: [{ sampleInvoice: 'kestrel' }] })
  await post('invoice-inbox/check')
  await post('support-ticket', SAMPLE_PAYLOADS.ticketBilling)
  await post('support-ticket', SAMPLE_PAYLOADS.ticketShippingEs)
  await post('ads-report/run', { date: '2026-11-05' })
  await until('support drafts in Slack', () => slack.messages.filter((m) => m.thread_ts).length >= 2)
  const review = slack.messages.find((m) => m.thread_ts)?.text.match(/https?:\/\/\S+$/)?.[0]
  if (review) {
    // The form is there once the run reaches its Wait node.
    await until('support review form', async () => (await (await fetch(review)).text()).includes('Reply to ticket'))
    const decision = new FormData()
    decision.append('field-0', 'Approve and send')
    await fetch(review, { method: 'POST', body: decision })
  }
  await until('invoice approval mail', () => mail.outbox.some((m) => m.subject.startsWith('Approve invoice')))
  // One permanent failure for the error workflow.
  stack.mocks.recorder.addFault({ service: 'meta', status: 400, times: 6, body: { error: { message: 'Invalid OAuth access token', type: 'OAuthException', code: 190 } } })
  await post('ads-report/run', { date: '2026-11-04' })
  await until('dead-letter alert', () => slack.messages.some((m) => m.text.startsWith('Workflow failed')))
  stack.mocks.recorder.clearFaults()

  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1680, height: 945 }, deviceScaleFactor: 2, colorScheme: 'light' })
  const page = await context.newPage()

  await page.goto(`${n8n}/signin`)
  await page.getByLabel(/email/i).fill(stack.settings.owner.email)
  await page.getByLabel(/password/i).fill(stack.settings.owner.password)
  await page.getByRole('button', { name: /sign in/i }).click()
  await page.waitForURL((url) => !url.pathname.includes('signin'), { timeout: 30_000 })

  for (const entry of WORKFLOW_CATALOG) {
    await page.goto(`${n8n}/workflow/${entry.id}`)
    await page.locator('.vue-flow__node').first().waitFor({ timeout: 30_000 })
    await hideToasts(page)
    await page.keyboard.press('1')
    await page.waitForTimeout(800)
    // n8n opens its checklist over the canvas some time after the page has loaded.
    const checklist = page.getByText('Ignore for all workflows')
    if (await checklist.isVisible()) {
      await checklist.click()
      await page.waitForTimeout(500)
      await hideToasts(page)
    }
    await page.screenshot({ path: join(OUT, `${entry.slug}-canvas.png`) })
    console.log(`[shots] ${entry.slug}-canvas.png`)
  }

  const runs = await stack.api.executions({ workflowId: WORKFLOW_IDS.leadCapture, status: 'success', limit: 10 })
  const hotRun = runs.at(-1)
  if (hotRun) {
    await page.goto(`${n8n}/workflow/${WORKFLOW_IDS.leadCapture}/executions/${hotRun.id}`)
    await page.locator('.vue-flow__node').first().waitFor({ timeout: 30_000 })
    await hideToasts(page)
    await page.waitForTimeout(1500)
    await page.screenshot({ path: join(OUT, 'execution-lead-capture.png') })
    console.log('[shots] execution-lead-capture.png')
    // The AI step's input and strict JSON output, as n8n shows them for a finished run.
    const preview = page.frameLocator('iframe').first()
    const aiNode = preview.locator('.vue-flow__node', { hasText: 'AI: qualify lead' }).first()
    const direct = page.locator('.vue-flow__node', { hasText: 'AI: qualify lead' }).first()
    const target = (await direct.count()) > 0 ? direct : aiNode
    await target.dblclick().catch(() => undefined)
    await page.waitForTimeout(2000)
    await page.screenshot({ path: join(OUT, 'execution-ai-step.png') })
    console.log('[shots] execution-ai-step.png')
  }
  const errorRuns = await stack.api.executions({ workflowId: WORKFLOW_IDS.errorHandler, limit: 5 })
  if (errorRuns[0]) {
    await page.goto(`${n8n}/workflow/${WORKFLOW_IDS.errorHandler}/executions/${errorRuns[0].id}`)
    await page.locator('.vue-flow__node').first().waitFor({ timeout: 30_000 })
    await hideToasts(page)
    await page.waitForTimeout(1500)
    await page.screenshot({ path: join(OUT, 'execution-error-handler.png') })
    console.log('[shots] execution-error-handler.png')
  }

  const form = await context.newPage()
  await form.goto(`${n8n}/form/lead-form`)
  await form.getByText('Talk to Larchmere Goods (demo)').waitFor()
  await form.screenshot({ path: join(OUT, 'hosted-lead-form.png'), fullPage: true })
  console.log('[shots] hosted-lead-form.png')

  const inspector = await context.newPage()
  for (const [tab, file] of [
    ['requests', 'inspector-requests.png'],
    ['crm', 'inspector-crm.png'],
    ['sheets', 'inspector-sheets.png'],
    ['messages', 'inspector-messages.png'],
  ] as const) {
    await inspector.goto(`${mockUrl}/__inspector/?tab=${tab}`)
    await inspector.locator('#status').filter({ hasText: 'Updated' }).waitFor()
    await inspector.screenshot({ path: join(OUT, file), fullPage: tab !== 'requests' })
    console.log(`[shots] ${file}`)
  }

  await browser.close()
} finally {
  await stack.stop()
}
