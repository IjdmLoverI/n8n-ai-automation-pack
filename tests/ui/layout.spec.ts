import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

// The inspector is the only page this project serves itself (the n8n editor is n8n's own UI).
// Every width a client might use, each in a tall and a short window.
const WIDTHS = [320, 390, 600, 768, 900, 962, 1024, 1100, 1366, 1920]
const HEIGHTS = [900, 700]
const TABS = ['Request log', 'CRM', 'Sheets', 'Slack & Telegram', 'Mail', 'LLM calls']

const LONG_NAME = 'Maximiliana-Alexandra Featherstonehaugh-Cholmondeley-Wolfeschlegelsteinhausenbergerdorff'
const LONG_TOKEN = 'x'.repeat(140)

test.beforeEach(({ isMobile }) => {
  test.skip(isMobile, 'sizes are set explicitly below')
})

async function fill(request: APIRequestContext) {
  await request.post('/__inspector/api/reset')
  const crm = { headers: { authorization: 'Bearer demo-crm-token' } }
  await request.post('/crm/crm/v3/objects/contacts', {
    ...crm,
    data: {
      properties: {
        email: `${LONG_NAME.toLowerCase()}@a-very-long-company-name-for-testing-layouts.example.test`,
        firstname: LONG_NAME,
        company: LONG_NAME,
        ai_lead_score: 88,
        ai_intent: 'purchase',
      },
    },
  })
  await request.post('/slack/services/T0DEMO/B0DEMO/demo-webhook-secret', { data: { text: `Hot lead ${LONG_NAME} ${LONG_TOKEN}` } })
  await request.post('/telegram/bot100200300:demo-telegram-token/sendMessage', {
    data: { chat_id: '-1001234567890', text: `<b>Hot lead</b> ${LONG_TOKEN}`, parse_mode: 'HTML' },
  })
  await request.post('/mail/mailboxes/invoices/messages', {
    headers: { authorization: 'Bearer demo-mail-token' },
    data: { from: `${LONG_NAME}@brightloom-supply.test`, subject: `Invoice ${LONG_TOKEN}`, attachments: [{ sampleInvoice: 'brightloom' }] },
  })
}

/** Everything that would look broken to a person: sideways scroll, cut-off or overlapping content. */
async function layoutProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = []
    const vw = document.documentElement.clientWidth
    const name = (e: Element) => `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}${e.className && typeof e.className === 'string' ? `.${e.className.split(' ')[0]}` : ''}`
    const visible = (e: Element) => {
      const r = e.getBoundingClientRect()
      const s = getComputedStyle(e)
      return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && !e.closest('[hidden]') && !(e.closest('details:not([open])') && e.tagName !== 'SUMMARY' && !e.closest('summary')) && !e.closest('.skip-link, .visually-hidden') && !((e.closest('thead')?.getBoundingClientRect().width ?? 99) <= 1)
    }
    if (document.documentElement.scrollWidth > vw) problems.push(`page scrolls sideways (${document.documentElement.scrollWidth} > ${vw})`)
    for (const e of Array.from(document.querySelectorAll('body *'))) {
      if (!visible(e)) continue
      const r = e.getBoundingClientRect()
      if (r.right > vw + 0.5 || r.left < -0.5) problems.push(`${name(e)} sticks out of the window (${Math.round(r.left)}..${Math.round(r.right)} of ${vw})`)
      const s = getComputedStyle(e)
      const scrollsX = /(auto|scroll|hidden)/.test(s.overflowX) && e.scrollWidth > e.clientWidth + 1
      if (scrollsX) problems.push(`${name(e)} hides or scrolls content sideways (${e.scrollWidth} > ${e.clientWidth})`)
      const scrollsY = /(auto|scroll)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 1
      if (scrollsY) problems.push(`${name(e)} scrolls inside a small box (${e.scrollHeight} > ${e.clientHeight})`)
    }
    for (const group of ['.toolbar > *', '.tabs > *', '.counts > li', '.brand > *']) {
      const items = Array.from(document.querySelectorAll(group)).filter(visible).map((e) => ({ e, r: e.getBoundingClientRect() }))
      for (const [i, first] of items.entries()) {
        for (const second of items.slice(i + 1)) {
          const a = first.r
          const b = second.r
          const overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
          if (overlap) problems.push(`${name(first.e)} overlaps ${name(second.e)} in ${group}`)
        }
      }
    }
    return problems
  })
}

for (const height of HEIGHTS) {
  for (const width of WIDTHS) {
    test.describe(`${width}x${height}`, () => {
      test.use({ viewport: { width, height } })

      test('every tab fits when filled with long names', async ({ page, request }) => {
        await fill(request)
        await page.goto('/__inspector/')
        await expect(page.locator('.request')).toHaveCount(4)
        for (const tab of TABS) {
          await page.getByRole('tab', { name: tab }).click()
          expect(await layoutProblems(page), tab).toEqual([])
        }
      })

      test('an opened request, the empty state and the error state fit', async ({ page, request }) => {
        await fill(request)
        await page.goto('/__inspector/')
        await expect(page.locator('.request')).toHaveCount(4)
        await page.locator('.request summary').first().click()
        expect(await layoutProblems(page), 'opened request').toEqual([])

        await page.getByRole('button', { name: 'Reset demo data' }).click()
        await expect(page.locator('.request')).toHaveCount(0)
        for (const tab of TABS) {
          await page.getByRole('tab', { name: tab }).click()
          expect(await layoutProblems(page), `${tab} (empty)`).toEqual([])
        }

        await page.route('**/__inspector/api/**', (route) => route.abort())
        await page.getByRole('button', { name: 'Refresh now' }).click()
        await expect(page.getByRole('status')).toContainText('Could not load data')
        expect(await layoutProblems(page), 'error state').toEqual([])
      })
    })
  }
}

test('an opened request stays open when the page refreshes itself', async ({ page, request }) => {
  await fill(request)
  await page.goto('/__inspector/')
  await expect(page.locator('.request')).toHaveCount(4)
  await page.locator('.request summary').nth(1).click()
  await expect(page.locator('.request[open]')).toHaveCount(1)
  // A new request arrives, so the log is drawn again.
  await request.post('/slack/services/T0DEMO/B0DEMO/demo-webhook-secret', { data: { text: 'another message' } })
  await page.getByRole('button', { name: 'Refresh now' }).click()
  await expect(page.locator('.request')).toHaveCount(5)
  await expect(page.locator('.request[open]')).toHaveCount(1)
})
