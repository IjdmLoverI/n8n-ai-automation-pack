import { beforeAll, describe, expect, it } from 'vitest'
import { mock, postWebhook, request, rowsOf, urlsIn, waitFor } from './helpers.ts'

describe('invoice inbox', () => {
  let approveUrl = ''

  beforeAll(async () => {
    await mock.reset()
    await mock.deliverInvoice('brightloom', 'billing@brightloom-supply.test', 'Invoice INV-2026-0412')
    await mock.deliverInvoice('kestrel', 'invoices@kestrel-hosting.test', 'Your November invoice')
    const res = await postWebhook('invoice-inbox/check')
    expect(res.status).toBe(202)
  })

  it('refuses an inbox check without the webhook key', async () => {
    expect((await postWebhook('invoice-inbox/check', {}, 'wrong')).status).toBe(403)
  })

  it('extracts both PDFs into accounting rows and flags the one whose totals do not add up', async () => {
    const rows = await waitFor('two invoice rows', async () => {
      const r = rowsOf((await mock.state()).sheets.Invoices)
      return r.length === 2 ? r : undefined
    })
    const good = rows.find((r) => r.invoice_number === 'INV-2026-0412')
    const bad = rows.find((r) => r.invoice_number === 'KCH-88213')
    expect(good).toMatchObject({
      vendor: 'Brightloom Office Supply (demo)',
      issue_date: '2026-11-02',
      due_date: '2026-12-02',
      currency: 'USD',
      subtotal: '742.5',
      tax: '59.4',
      total: '801.9',
      status: 'pending_approval',
      issues: '',
    })
    expect(good?.approval_token).toMatch(/^[0-9a-f]{32,}$/)
    expect(JSON.parse(good?.line_items ?? '[]')).toHaveLength(3)
    expect(bad).toMatchObject({ status: 'needs_review', currency: 'EUR', approval_token: '' })
    expect(bad?.issues).toContain('total says 172.00')
    expect(bad?.message_id).not.toBe(good?.message_id)

    const state = await mock.state()
    expect(state.mail.inbox.every((m) => m.seen)).toBe(true)
    expect(state.llm.calls.filter((c) => c.task === 'invoice extraction')).toHaveLength(2)
  })

  it('emails the approver with approve and reject links and tells finance about the bad invoice', async () => {
    const state = await waitFor('approval email', async () => {
      const s = await mock.state()
      return s.mail.sent.length === 1 && s.slack.messages.length === 1 ? s : undefined
    })
    const mail = state.mail.sent[0]
    expect(mail?.to).toBe('finance.lead@larchmere-goods.test')
    expect(mail?.subject).toBe('Approve invoice INV-2026-0412 from Brightloom Office Supply (demo) (801.90 USD)')
    const links = urlsIn(mail?.text ?? '')
    approveUrl = links.find((u) => u.includes('decision=approve')) ?? ''
    expect(approveUrl).toContain('/webhook/invoice-approval?invoice=INV-2026-0412&token=')
    expect(links.some((u) => u.includes('decision=reject'))).toBe(true)

    const flag = state.slack.messages[0]
    expect(flag?.channel).toBe(state.slack.channels['#finance'])
    expect(flag?.text).toContain('KCH-88213')
    expect(flag?.text).toContain('needs review')
  })

  it('decides nothing when the link is only opened, as a mail scanner does', async () => {
    const page = await request(approveUrl)
    expect(page.status).toBe(200)
    expect(page.text).toContain('Approve invoice INV-2026-0412?')
    expect(page.text).toContain('<form method="post">')

    const state = await mock.state()
    const row = rowsOf(state.sheets.Invoices).find((r) => r.invoice_number === 'INV-2026-0412')
    expect(row?.status).toBe('pending_approval')
    expect(row?.approval_token).not.toBe('')
    expect(state.slack.messages.some((m) => m.text.includes('via the approval link'))).toBe(false)
  })

  it('records the decision when the button is pressed, once', async () => {
    const page = await request(approveUrl, { method: 'POST' })
    expect(page.status).toBe(200)
    expect(page.text).toContain('Invoice INV-2026-0412 approved')

    const row = rowsOf((await mock.state()).sheets.Invoices).find((r) => r.invoice_number === 'INV-2026-0412')
    expect(row?.status).toBe('approved')
    expect(row?.approval_token).toBe('')
    expect(row?.decided_at).not.toBe('')
    const confirm = (await mock.state()).slack.messages.at(-1)
    expect(confirm?.text).toContain('was approved via the approval link')

    for (const method of ['GET', 'POST']) {
      const reused = await request(approveUrl, { method })
      expect(reused.status).toBe(410)
      expect(reused.text).toContain('no longer valid')
    }
  })

  it('rejects a forged token', async () => {
    const forged = approveUrl.replace(/token=[0-9a-f]+/, 'token=deadbeef')
    expect((await request(forged)).status).toBe(410)
    expect((await request(forged, { method: 'POST' })).status).toBe(410)
  })
})
