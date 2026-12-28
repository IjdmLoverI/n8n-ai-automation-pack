import { AxeBuilder } from '@axe-core/playwright'
import { expect, test, type APIRequestContext } from '@playwright/test'

async function seed(request: APIRequestContext) {
  await request.post('/__inspector/api/reset')
  await request.post('/crm/crm/v3/objects/contacts', {
    headers: { authorization: 'Bearer demo-crm-token' },
    data: { properties: { email: 'avery.quinn@northgate-labs.test', firstname: 'Avery', ai_lead_score: 88, ai_intent: 'purchase' } },
  })
  await request.post('/slack/services/T0DEMO/B0DEMO/demo-webhook-secret', { data: { text: 'Hot lead (88/100): Avery Quinn &lt;b&gt;R&amp;D&lt;/b&gt;' } })
  await request.post('/telegram/bot100200300:demo-telegram-token/sendMessage', {
    data: { chat_id: '-1001234567890', text: '<b>Hot lead</b> - score 88/100', parse_mode: 'HTML' },
  })
  await request.post('/mail/mailboxes/invoices/messages', {
    headers: { authorization: 'Bearer demo-mail-token' },
    data: { from: 'billing@brightloom-supply.test', subject: 'Invoice', attachments: [{ sampleInvoice: 'brightloom' }] },
  })
}

test.beforeEach(async ({ request }) => seed(request))

test('shows the request log with secrets redacted and lets you filter by service', async ({ page }) => {
  await page.goto('/__inspector/')
  await expect(page.getByRole('heading', { name: 'Mock services inspector' })).toBeVisible()
  await expect(page.locator('.request')).toHaveCount(4)

  await page.getByLabel('Service', { exact: true }).selectOption('telegram')
  await expect(page.locator('.request')).toHaveCount(1)
  await page.locator('.request summary').first().click()
  await expect(page.locator('.request pre').first()).toContainText('Hot lead')
  await expect(page.locator('.request .path')).toContainText('/bot<token>/sendMessage')
  await expect(page.locator('body')).not.toContainText('demo-telegram-token')
})

test('switches views with the keyboard and shows service state', async ({ page }) => {
  await page.goto('/__inspector/')
  await page.getByRole('tab', { name: 'Request log' }).focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('tab', { name: 'CRM' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('table', { name: 'Contacts' })).toContainText('avery.quinn@northgate-labs.test')

  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('tabpanel', { name: 'Slack & Telegram' })).toContainText('Hot lead (88/100): Avery Quinn <b>R&D</b>')

  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('table', { name: 'Inbox' })).toContainText('INV-2026-0412.pdf')
})

test('reset clears the demo data', async ({ page }) => {
  await page.goto('/__inspector/')
  await expect(page.locator('.request')).toHaveCount(4)
  await page.getByRole('button', { name: 'Reset demo data' }).click()
  await expect(page.getByRole('status')).toContainText('requests')
  await expect(page.locator('.request')).toHaveCount(0)
})

test('has no serious or critical accessibility violations', async ({ page }) => {
  await page.goto('/__inspector/')
  await expect(page.locator('.request')).toHaveCount(4)
  for (const tab of ['Request log', 'CRM', 'Sheets', 'Slack & Telegram', 'Mail', 'LLM calls']) {
    await page.getByRole('tab', { name: tab }).click()
    const results = await new AxeBuilder({ page }).analyze()
    const blocking = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
    expect(blocking, `${tab}: ${blocking.map((v) => v.id).join(', ')}`).toEqual([])
  }
})

test('fits a phone screen without horizontal scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto('/__inspector/')
  await expect(page.locator('.request')).toHaveCount(4)
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
})
