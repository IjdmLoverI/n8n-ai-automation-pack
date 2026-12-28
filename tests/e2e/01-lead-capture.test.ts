import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { SAMPLE_PAYLOADS } from '../../src/samples/payloads.ts'
import { WORKFLOW_IDS } from '../../src/workflows/ids.ts'
import { executionsOf, mock, n8nUrl, postWebhook, request, rowsOf, settle, waitFor } from './helpers.ts'

async function leadRow(email: string) {
  return waitFor(`Leads row for ${email}`, async () => rowsOf((await mock.state()).sheets.Leads).find((r) => r.email === email))
}

describe('lead capture', () => {
  let startedAt = ''
  beforeAll(() => {
    // n8n stores start times with second precision.
    startedAt = new Date(Date.now() - 2000).toISOString()
  })
  beforeEach(() => mock.reset())

  it('qualifies a hot lead, creates contact and deal, alerts Slack and Telegram, logs it and drafts a reply', async () => {
    const res = await postWebhook<{ status: string }>('lead-capture', SAMPLE_PAYLOADS.leadHot)
    expect(res.status).toBe(202)
    expect(res.body.status).toBe('accepted')

    const email = SAMPLE_PAYLOADS.leadHot.email
    const state = await waitFor('reply draft', async () => {
      const s = await mock.state()
      return s.mail.drafts.some((d) => d.to === email) ? s : undefined
    })

    const contact = state.crm.contacts.find((c) => c.properties.email === email)
    expect(contact?.properties).toMatchObject({ firstname: 'Priya', lastname: 'Natarajan', ai_intent: 'purchase', hs_lead_status: 'OPEN' })
    expect(Number(contact?.properties.ai_lead_score)).toBeGreaterThanOrEqual(70)
    expect(state.crm.deals).toHaveLength(1)
    expect(state.crm.deals[0]?.associations?.contacts).toEqual([contact?.id])
    expect(state.crm.deals[0]?.properties.amount).toBe('25000')

    const slack = state.slack.messages.filter((m) => m.via === 'webhook')
    expect(slack).toHaveLength(1)
    expect(slack[0]?.text).toContain('Hot lead')
    const alert = (await mock.requests('slack')).find((r) => r.method === 'POST')
    expect(alert?.body).toMatchObject({ unfurl_links: false, unfurl_media: false })
    expect(state.telegram.messages).toHaveLength(1)
    expect(state.telegram.messages[0]?.parse_mode).toBe('HTML')
    expect(state.telegram.messages[0]?.text).toContain('Fernbrook Dental Group (demo)')

    const row = await leadRow(email)
    expect(row).toMatchObject({ status: 'hot', intent: 'purchase', crm_contact_id: contact?.id })
    expect(state.mail.drafts[0]?.subject).toBe('Your quote request at Larchmere Goods')
    expect(state.llm.calls.map((c) => c.task)).toEqual(['lead qualification', 'lead reply'])
  })

  it('updates an existing contact instead of creating a duplicate (dedupe by email)', async () => {
    const res = await postWebhook('lead-capture', SAMPLE_PAYLOADS.leadExisting)
    expect(res.status).toBe(202)
    await leadRow('ines.moreau@harborline-studio.test')
    const state = await mock.state()
    const matches = state.crm.contacts.filter((c) => c.properties.email === 'ines.moreau@harborline-studio.test')
    expect(matches).toHaveLength(1)
    expect(matches[0]?.id).toBe('1001')
    expect(matches[0]?.properties.ai_intent).toBe('purchase')
    const crmCalls = await mock.requests('crm')
    expect(crmCalls.some((r) => r.method === 'PATCH' && r.path === '/crm/v3/objects/contacts/1001')).toBe(true)
    expect(crmCalls.some((r) => r.method === 'POST' && r.path === '/crm/v3/objects/contacts')).toBe(false)
  })

  it('recovers when the contact appears between search and create (HubSpot 409)', async () => {
    // A stale search result simulates two submissions racing each other.
    await mock.fault({ service: 'crm', pathIncludes: '/contacts/search', status: 200, body: { total: 0, results: [] }, times: 1 })
    const res = await postWebhook('lead-capture', SAMPLE_PAYLOADS.leadExisting)
    expect(res.status).toBe(202)
    const row = await leadRow('ines.moreau@harborline-studio.test')
    expect(row.crm_contact_id).toBe('1001')
    const crmCalls = await mock.requests('crm')
    expect(crmCalls.find((r) => r.method === 'POST' && r.path === '/crm/v3/objects/contacts')?.status).toBe(409)
    expect(crmCalls.some((r) => r.method === 'PATCH' && r.path === '/crm/v3/objects/contacts/1001')).toBe(true)
    expect((await mock.state()).crm.contacts.filter((c) => c.properties.email?.startsWith('ines.'))).toHaveLength(1)
  })

  it('keeps a cold lead out of the alerts but still logs it and drafts a reply', async () => {
    await postWebhook('lead-capture', SAMPLE_PAYLOADS.leadCold)
    const row = await leadRow(SAMPLE_PAYLOADS.leadCold.email)
    expect(row.status).toBe('nurture')
    await waitFor('cold lead draft', async () => (await mock.state()).mail.drafts.some((d) => d.to === SAMPLE_PAYLOADS.leadCold.email))
    const state = await mock.state()
    expect(state.crm.deals).toHaveLength(0)
    expect(state.slack.messages).toHaveLength(0)
    expect(state.telegram.messages).toHaveLength(0)
  })

  it('logs spam without touching the CRM or drafting a reply', async () => {
    await postWebhook('lead-capture', SAMPLE_PAYLOADS.leadSpam)
    const row = await leadRow(SAMPLE_PAYLOADS.leadSpam.email)
    expect(row).toMatchObject({ status: 'spam', intent: 'spam', crm_contact_id: '' })
    expect(await mock.requests('crm')).toHaveLength(0)
    expect((await mock.state()).mail.drafts).toHaveLength(0)
  })

  it('rejects an invalid payload with 400 and never calls the model', async () => {
    const res = await postWebhook<{ status: string; errors: string[] }>('lead-capture', { name: '', email: 'nope' })
    expect(res.status).toBe(400)
    expect(res.body.errors).toEqual(['email is missing or invalid', 'name is required', 'message is required'])
    expect(await mock.requests('llm')).toHaveLength(0)
  })

  it('stores text that looks like a formula as plain text', async () => {
    const lead = { ...SAMPLE_PAYLOADS.leadCold, email: 'formula@example.test', name: '=HYPERLINK("x","open")' }
    await postWebhook('lead-capture', lead)
    expect((await leadRow(lead.email)).name).toBe(lead.name)
    const append = (await mock.requests('sheets')).find((r) => r.path.includes('Leads'))
    expect(append?.query.valueInputOption).toBe('RAW')
  })

  it('accepts leads from the hosted n8n form', async () => {
    const page = await request(`${n8nUrl}/form/lead-form`)
    expect(page.status).toBe(200)
    expect(page.text).toContain('Talk to Larchmere Goods (demo)')

    const form = new FormData()
    form.append('field-0', 'Avery Quinn')
    form.append('field-1', 'avery.quinn@northgate-labs.test')
    form.append('field-2', 'Northgate Labs (demo)')
    form.append('field-3', 'We need a proposal for 25 desks next week, budget about $15,000.')
    form.append('field-4', '$15,000')
    const submitted = await fetch(`${n8nUrl}/form/lead-form`, { method: 'POST', body: form })
    expect(submitted.status).toBe(200)
    const row = await leadRow('avery.quinn@northgate-labs.test')
    expect(row).toMatchObject({ source: 'hosted-form', status: 'hot' })
  })

  it('finished every run of this file without errors', async () => {
    await settle()
    // Only this file's own webhook and form runs; retries started by the error-handling tests are excluded.
    const runs = (await executionsOf(WORKFLOW_IDS.leadCapture)).filter((r) => r.startedAt >= startedAt && r.mode !== 'retry')
    expect(runs.length).toBeGreaterThanOrEqual(7)
    expect(runs.filter((r) => r.status === 'error')).toEqual([])
  })
})
