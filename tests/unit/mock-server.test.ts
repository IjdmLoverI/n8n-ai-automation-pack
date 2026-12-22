import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { startMockServer, type MockServer } from '../../src/mocks/server.ts'
import { loadDemoConfig } from '../../src/shared/demo-config.ts'

const config = loadDemoConfig({})
let mocks: MockServer

async function call(path: string, init: RequestInit & { json?: unknown; token?: string } = {}) {
  const headers = new Headers(init.headers)
  if (init.json !== undefined) headers.set('content-type', 'application/json')
  if (init.token) headers.set('authorization', `Bearer ${init.token}`)
  const res = await fetch(`${mocks.url}${path}`, {
    ...init,
    headers,
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  })
  const type = res.headers.get('content-type') ?? ''
  const body = type.includes('json') ? await res.json() : type.includes('pdf') ? Buffer.from(await res.arrayBuffer()) : await res.text()
  return { status: res.status, body }
}

beforeAll(async () => {
  mocks = await startMockServer({ port: 0, config })
})

afterAll(async () => {
  await mocks.close()
})

beforeEach(async () => {
  await call('/__inspector/api/reset', { method: 'POST' })
})

describe('CRM (HubSpot v3 subset)', () => {
  const token = config.tokens.crm

  it('rejects calls without the private app token', async () => {
    const res = await call('/crm/crm/v3/objects/contacts')
    expect(res.status).toBe(401)
    expect(res.body.category).toBe('INVALID_AUTHENTICATION')
  })

  it('finds seeded contacts by email, case-insensitively', async () => {
    const res = await call('/crm/crm/v3/objects/contacts/search', {
      method: 'POST',
      token,
      json: { filterGroups: [{ filters: [{ propertyName: 'email', operator: 'EQ', value: 'INES.MOREAU@harborline-studio.test' }] }] },
    })
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(1)
    expect(res.body.results[0].properties.firstname).toBe('Ines')
  })

  it('creates, conflicts on duplicate email and updates', async () => {
    const created = await call('/crm/crm/v3/objects/contacts', {
      method: 'POST',
      token,
      json: { properties: { email: 'New.Person@example.test', firstname: 'New', ai_lead_score: 81 } },
    })
    expect(created.status).toBe(201)
    expect(created.body.properties).toMatchObject({ email: 'new.person@example.test', ai_lead_score: '81' })

    const duplicate = await call('/crm/crm/v3/objects/contacts', {
      method: 'POST',
      token,
      json: { properties: { email: 'new.person@example.test' } },
    })
    expect(duplicate.status).toBe(409)
    expect(duplicate.body.message).toContain(`Existing ID: ${created.body.id}`)

    const updated = await call(`/crm/crm/v3/objects/contacts/${created.body.id}`, {
      method: 'PATCH',
      token,
      json: { properties: { ai_intent: 'purchase' } },
    })
    expect(updated.body.properties).toMatchObject({ firstname: 'New', ai_intent: 'purchase' })
  })

  it('validates deal associations', async () => {
    const bad = await call('/crm/crm/v3/objects/deals', {
      method: 'POST',
      token,
      json: { properties: { dealname: 'X' }, associations: [{ to: { id: '999999' }, types: [] }] },
    })
    expect(bad.status).toBe(400)
    const ok = await call('/crm/crm/v3/objects/deals', {
      method: 'POST',
      token,
      json: { properties: { dealname: 'Office fit-out', amount: 25000 }, associations: [{ to: { id: '1001' }, types: [] }] },
    })
    expect(ok.status).toBe(201)
    expect(ok.body.associations.contacts).toEqual(['1001'])
  })
})

describe('Sheets (Google Sheets v4 values subset)', () => {
  const token = config.tokens.sheets
  const base = `/sheets/v4/spreadsheets/${config.spreadsheetId}/values`

  it('appends below the last filled row and reads values back as strings', async () => {
    const range = encodeURIComponent('Leads!A:K')
    const append = await call(`${base}/${range}:append?valueInputOption=USER_ENTERED`, {
      method: 'POST',
      token,
      json: { values: [['2026-11-07', 'Ada', 'ada@example.test', '', 'website', 72]] },
    })
    expect(append.status).toBe(200)
    expect(append.body.updates.updatedRange).toBe('Leads!A2:F2')

    const again = await call(`${base}/${range}:append?valueInputOption=RAW`, { method: 'POST', token, json: { values: [['x']] } })
    expect(again.body.updates.updatedRange).toBe('Leads!A3')

    const read = await call(`${base}/${encodeURIComponent('Leads!A2:F')}`, { token })
    expect(read.body.values).toEqual([['2026-11-07', 'Ada', 'ada@example.test', '', 'website', '72'], ['x']])
  })

  it('updates a cell range and requires valueInputOption', async () => {
    const missing = await call(`${base}/${encodeURIComponent('Invoices!L2')}`, { method: 'PUT', token, json: { values: [['approved']] } })
    expect(missing.status).toBe(400)
    const put = await call(`${base}/${encodeURIComponent('Invoices!L2:M2')}?valueInputOption=RAW`, {
      method: 'PUT',
      token,
      json: { values: [['approved', 'none']] },
    })
    expect(put.body).toMatchObject({ updatedRange: 'Invoices!L2:M2', updatedCells: 2 })
  })

  it('returns Google-style errors for unknown spreadsheets and sheets', async () => {
    expect((await call('/sheets/v4/spreadsheets/nope/values/Leads', { token })).status).toBe(404)
    expect((await call(`${base}/Nope!A1`, { token })).status).toBe(400)
  })
})

describe('Slack', () => {
  it('accepts incoming webhooks only on the configured path', async () => {
    const ok = await call(`/slack/services/${config.tokens.slackWebhookPath}`, { method: 'POST', json: { text: 'Hot lead' } })
    expect(ok).toEqual({ status: 200, body: 'ok' })
    expect((await call('/slack/services/T1/B1/wrong', { method: 'POST', json: { text: 'x' } })).status).toBe(404)
    expect((await call(`/slack/services/${config.tokens.slackWebhookPath}`, { method: 'POST', json: {} })).body).toBe('no_text')
  })

  it('posts messages and thread replies through chat.postMessage', async () => {
    const token = config.tokens.slackBot
    const parent = await call('/slack/api/chat.postMessage', { method: 'POST', token, json: { channel: '#support', text: 'Ticket' } })
    expect(parent.body.ok).toBe(true)
    const reply = await call('/slack/api/chat.postMessage', {
      method: 'POST',
      token,
      json: { channel: '#support', text: 'Draft', thread_ts: parent.body.ts },
    })
    expect(reply.body).toMatchObject({ ok: true, message: { thread_ts: parent.body.ts } })
    const lost = await call('/slack/api/chat.postMessage', { method: 'POST', token, json: { channel: '#nowhere', text: 'x' } })
    expect(lost.body).toEqual({ ok: false, error: 'channel_not_found' })
  })
})

describe('Telegram', () => {
  const bot = `/telegram/bot${config.tokens.telegram}`

  it('sends to the demo chat and validates HTML entities like Telegram does', async () => {
    const ok = await call(`${bot}/sendMessage`, {
      method: 'POST',
      json: { chat_id: config.telegramChatId, text: '<b>Hot lead</b> score 88', parse_mode: 'HTML' },
    })
    expect(ok.body.ok).toBe(true)
    const broken = await call(`${bot}/sendMessage`, {
      method: 'POST',
      json: { chat_id: config.telegramChatId, text: '<b>unclosed', parse_mode: 'HTML' },
    })
    expect(broken.status).toBe(400)
    expect(broken.body.description).toContain("can't parse entities")
    const unknownChat = await call(`${bot}/sendMessage`, { method: 'POST', json: { chat_id: '42', text: 'hi' } })
    expect(unknownChat.body.description).toBe('Bad Request: chat not found')
    expect((await call('/telegram/bot1:wrong/sendMessage', { method: 'POST', json: {} })).status).toBe(401)
  })
})

describe('Meta Ads insights', () => {
  const path = `/meta/v21.0/act_${config.metaAdAccountId}/insights`

  it('returns deterministic campaign rows as Graph API strings', async () => {
    const query = `level=campaign&fields=campaign_name,spend,impressions,clicks,actions,action_values&time_range=${encodeURIComponent('{"since":"2026-11-05","until":"2026-11-05"}')}`
    const first = await call(`${path}?${query}`, { token: config.tokens.meta })
    const second = await call(`${path}?${query}`, { token: config.tokens.meta })
    expect(first.status).toBe(200)
    expect(first.body.data).toHaveLength(4)
    expect(first.body).toEqual(second.body)
    const row = first.body.data[0]
    expect(typeof row.spend).toBe('string')
    expect(row.date_start).toBe('2026-11-05')
    expect(row.actions.some((a: { action_type: string }) => a.action_type === 'purchase')).toBe(true)
  })

  it('answers bad tokens with OAuthException code 190', async () => {
    const res = await call(`${path}?access_token=nope`)
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe(190)
  })
})

describe('Mail', () => {
  const token = config.tokens.mail

  it('delivers a sample PDF invoice, fetches it once and serves the attachment', async () => {
    const delivered = await call('/mail/mailboxes/invoices/messages', {
      method: 'POST',
      token,
      json: { from: 'billing@brightloom-supply.test', subject: 'Invoice', attachments: [{ sampleInvoice: 'brightloom' }] },
    })
    expect(delivered.status).toBe(201)
    const first = await call('/mail/mailboxes/invoices/fetch', { method: 'POST', token, json: {} })
    expect(first.body.messages).toHaveLength(1)
    const second = await call('/mail/mailboxes/invoices/fetch', { method: 'POST', token, json: {} })
    expect(second.body.messages).toHaveLength(0)

    const message = first.body.messages[0]
    const pdf = await call(`/mail/messages/${message.id}/attachments/${message.attachments[0].id}`, { token })
    expect(Buffer.isBuffer(pdf.body)).toBe(true)
    expect((pdf.body as Buffer).subarray(0, 8).toString()).toBe('%PDF-1.4')
  })

  it('validates outgoing mail', async () => {
    expect((await call('/mail/send', { method: 'POST', token, json: { to: 'not-an-email', subject: 'x', text: 'y' } })).status).toBe(422)
    const sent = await call('/mail/send', { method: 'POST', token, json: { to: 'a@example.test', subject: 'Hi', text: 'Body' } })
    expect(sent).toMatchObject({ status: 202, body: { status: 'queued' } })
    const drafted = await call('/mail/drafts', { method: 'POST', token, json: { to: 'a@example.test', subject: 'Hi', text: 'Draft' } })
    expect(drafted.status).toBe(201)
  })
})

describe('Inspector', () => {
  it('records requests with secrets redacted', async () => {
    await call(`/telegram/bot${config.tokens.telegram}/getMe`)
    await call('/crm/crm/v3/objects/contacts', { token: config.tokens.crm })
    const { body } = await call('/__inspector/api/requests')
    const [telegram, crm] = body.requests
    expect(telegram.path).toBe('/bot<token>/getMe')
    expect(crm.headers.authorization).toBe('Bearer demo-c…')
    expect(JSON.stringify(body)).not.toContain(config.tokens.telegram)
  })

  it('injects faults that expire after the given number of hits', async () => {
    await call('/__inspector/api/faults', { method: 'POST', json: { service: 'crm', status: 503, times: 1 } })
    const failed = await call('/crm/crm/v3/objects/contacts', { token: config.tokens.crm })
    const recovered = await call('/crm/crm/v3/objects/contacts', { token: config.tokens.crm })
    expect([failed.status, recovered.status]).toEqual([503, 200])
    const { body } = await call('/__inspector/api/requests?service=crm')
    expect(body.requests[0].fault).toContain('injected 503')
  })

  it('serves the inspector page', async () => {
    const page = await call('/__inspector/')
    expect(page.status).toBe(200)
    expect(String(page.body)).toContain('Mock services inspector')
  })
})

describe('public demo safety', () => {
  it('refuses a request body above the size limit and keeps serving', async () => {
    const big = await call('/slack/services/T0DEMO/B0DEMO/demo-webhook-secret', { method: 'POST', json: { text: 'x'.repeat(1_100_000) } })
    expect(big.status).toBe(413)
    expect(big.body.error).toBe('payload_too_large')
    const small = await call('/slack/services/T0DEMO/B0DEMO/demo-webhook-secret', { method: 'POST', json: { text: 'hello' } })
    expect(small.status).toBe(200)
  })
})
