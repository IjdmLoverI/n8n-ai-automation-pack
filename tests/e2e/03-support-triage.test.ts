import { beforeEach, describe, expect, it } from 'vitest'
import { SAMPLE_PAYLOADS } from '../../src/samples/payloads.ts'
import { mock, postWebhook, request, settle, urlsIn, waitFor, type MockState } from './helpers.ts'

async function threadFor(ticketId: string) {
  return waitFor(`Slack thread for ${ticketId}`, async () => {
    const s = await mock.state()
    const parent = s.slack.messages.find((m) => !m.thread_ts && m.text.includes(`(${ticketId})`))
    const draft = parent && s.slack.messages.find((m) => m.thread_ts === parent.ts)
    return parent && draft ? { state: s, parent, draft } : undefined
  })
}

/** The link is posted just before the Wait node starts waiting; until then n8n answers with an empty page. */
async function openReviewForm(url: string) {
  return waitFor('the review form', async () => {
    const res = await request(url)
    return res.text.includes('Reply to ticket') ? res : undefined
  })
}

function submitDecision(url: string, decision: 'Approve and send' | 'Reject') {
  const form = new FormData()
  form.append('field-0', decision)
  return request(url, { method: 'POST', body: form })
}

function channelName(state: MockState, id: string): string | undefined {
  return Object.entries(state.slack.channels).find(([, value]) => value === id)?.[0]
}

describe('support triage', () => {
  beforeEach(() => mock.reset())

  it('refuses a ticket without the webhook key', async () => {
    expect((await postWebhook('support-ticket', SAMPLE_PAYLOADS.ticketBilling, 'wrong')).status).toBe(403)
    expect(await mock.requests('llm')).toHaveLength(0)
  })

  it('routes an angry billing ticket as urgent, drafts a reply and sends it only after approval', async () => {
    const res = await postWebhook<{ ticket: string }>('support-ticket', SAMPLE_PAYLOADS.ticketBilling)
    expect(res.status).toBe(202)
    expect(res.body.ticket).toBe('T-1042')

    const { state, parent, draft } = await threadFor('T-1042')
    expect(channelName(state, parent.channel)).toBe('#support-urgent')
    expect(parent.text).toContain('Category: billing | Urgency: high | Sentiment: negative | Language: en')
    expect(draft.text).toContain('Draft reply (en), not sent yet')
    expect(draft.text).toContain('refunded')
    expect(state.mail.sent).toHaveLength(0)

    for (const post of (await mock.requests('slack')).filter((r) => r.path.endsWith('chat.postMessage'))) {
      expect(post.body).toMatchObject({ unfurl_links: false, unfurl_media: false })
    }

    // Opening the link, as a scanner or a chat preview does, sends nothing.
    const [review = ''] = urlsIn(draft.text)
    const page = await openReviewForm(review)
    expect(page.status).toBe(200)
    expect(page.text).toContain('Re: Charged twice for order #5521')
    expect(page.text).toContain('Approve and send')
    await settle()
    expect((await mock.state()).mail.sent).toHaveLength(0)

    expect((await submitDecision(review, 'Approve and send')).status).toBe(200)

    const after = await waitFor('reply sent', async () => {
      const s = await mock.state()
      return s.mail.sent.length === 1 ? s : undefined
    })
    expect(after.mail.sent[0]).toMatchObject({ to: 'jordan.pike@example.test', subject: 'Re: Charged twice for order #5521', inReplyTo: 'T-1042' })
    await waitFor('the note in the thread', async () =>
      (await mock.state()).slack.messages.some((m) => m.thread_ts === parent.ts && m.text.startsWith('Approved and sent')),
    )

    // The link works once: a second answer changes nothing.
    await settle()
    const before = (await mock.state()).slack.messages.length
    await submitDecision(review, 'Reject')
    await settle()
    const final = await mock.state()
    expect(final.mail.sent).toHaveLength(1)
    expect(final.slack.messages).toHaveLength(before)
  })

  it('answers in Spanish, routes to the general queue and sends nothing when the draft is rejected', async () => {
    await postWebhook('support-ticket', SAMPLE_PAYLOADS.ticketShippingEs)
    const { state, parent, draft } = await threadFor('T-1043')
    expect(channelName(state, parent.channel)).toBe('#support')
    expect(parent.text).toContain('Category: shipping')
    expect(draft.text).toContain('Draft reply (es)')
    expect(draft.text).toContain('Hola Lucía')

    const [review = ''] = urlsIn(draft.text)
    await openReviewForm(review)
    expect((await submitDecision(review, 'Reject')).status).toBe(200)

    const after = await waitFor('rejection note', async () => {
      const s = await mock.state()
      return s.slack.messages.some((m) => m.thread_ts === parent.ts && m.text.startsWith('Rejected by the reviewer')) ? s : undefined
    })
    expect(after.mail.sent).toHaveLength(0)
  })

  it('routes a German login problem to the general queue with a German draft', async () => {
    await postWebhook('support-ticket', SAMPLE_PAYLOADS.ticketTechnicalDe)
    const { state, parent, draft } = await threadFor('T-1044')
    expect(channelName(state, parent.channel)).toBe('#support')
    expect(parent.text).toContain('Category: technical')
    expect(draft.text).toContain('Hallo Matthias')
  })

  it('escapes ticket text in Slack and on the review form', async () => {
    await postWebhook('support-ticket', { ...SAMPLE_PAYLOADS.ticketBilling, id: 'T-1045', subject: '<!channel> refund', customer_name: '<img src=x>' })
    const { parent, draft } = await threadFor('T-1045')
    expect(parent.text).toContain('&lt;!channel&gt; refund')
    expect(parent.text).not.toMatch(/<!channel>|<img/)
    const page = await openReviewForm(urlsIn(draft.text)[0] ?? '')
    expect(page.text).not.toMatch(/<!channel>|<img src=x>/)
  })

  it('rejects a ticket without a customer email', async () => {
    const res = await postWebhook<{ errors: string[] }>('support-ticket', { subject: 'Hi', body: 'Help' })
    expect(res.status).toBe(400)
    expect(res.body.errors).toContain('customer_email is missing or invalid')
  })
})
