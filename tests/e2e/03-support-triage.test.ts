import { beforeEach, describe, expect, it } from 'vitest'
import { SAMPLE_PAYLOADS } from '../../src/samples/payloads.ts'
import { mock, postWebhook, request, urlsIn, waitFor, type MockState } from './helpers.ts'

async function threadFor(ticketId: string) {
  return waitFor(`Slack thread for ${ticketId}`, async () => {
    const s = await mock.state()
    const parent = s.slack.messages.find((m) => !m.thread_ts && m.text.includes(`(${ticketId})`))
    const draft = parent && s.slack.messages.find((m) => m.thread_ts === parent.ts)
    return parent && draft ? { state: s, parent, draft } : undefined
  })
}

/** The links are posted just before the Wait node starts waiting; until then n8n answers 409. */
async function openResumeLink(url: string) {
  return waitFor('the execution to wait for approval', async () => {
    const res = await request(url)
    return res.status === 409 ? undefined : res
  })
}

function channelName(state: MockState, id: string): string | undefined {
  return Object.entries(state.slack.channels).find(([, value]) => value === id)?.[0]
}

describe('support triage', () => {
  beforeEach(() => mock.reset())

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

    const approve = urlsIn(draft.text).find((u) => u.includes('decision=approve'))
    expect(approve).toBeDefined()
    const page = await openResumeLink(approve ?? '')
    expect(page.status).toBe(200)
    expect(page.text).toContain('Reply sent')

    const after = await waitFor('reply sent', async () => {
      const s = await mock.state()
      return s.mail.sent.length === 1 ? s : undefined
    })
    expect(after.mail.sent[0]).toMatchObject({ to: 'jordan.pike@example.test', subject: 'Re: Charged twice for order #5521', inReplyTo: 'T-1042' })
    const note = after.slack.messages.find((m) => m.thread_ts === parent.ts && m.text.startsWith('Approved and sent'))
    expect(note).toBeDefined()
  })

  it('answers in Spanish, routes to the general queue and sends nothing when the draft is rejected', async () => {
    await postWebhook('support-ticket', SAMPLE_PAYLOADS.ticketShippingEs)
    const { state, parent, draft } = await threadFor('T-1043')
    expect(channelName(state, parent.channel)).toBe('#support')
    expect(parent.text).toContain('Category: shipping')
    expect(draft.text).toContain('Draft reply (es)')
    expect(draft.text).toContain('Hola Lucía')

    const reject = urlsIn(draft.text).find((u) => u.includes('decision=reject'))
    const page = await openResumeLink(reject ?? '')
    expect(page.status).toBe(200)
    expect(page.text).toContain('Draft not sent')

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

  it('rejects a ticket without a customer email', async () => {
    const res = await postWebhook<{ errors: string[] }>('support-ticket', { subject: 'Hi', body: 'Help' })
    expect(res.status).toBe(400)
    expect(res.body.errors).toContain('customer_email is missing or invalid')
  })
})
