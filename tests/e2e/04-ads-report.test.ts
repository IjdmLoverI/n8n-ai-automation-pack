import { beforeAll, describe, expect, it } from 'vitest'
import { mock, postWebhook, rowsOf, waitFor, type MockState } from './helpers.ts'

describe('scheduled ads report (run on demand for a fixed date)', () => {
  let row: Record<string, string>
  let state: MockState

  beforeAll(async () => {
    await mock.reset()
    const res = await postWebhook('ads-report/run', { date: '2026-11-05' })
    expect(res.status).toBe(202)
    // The caller learns nothing about the numbers.
    expect(res.body).toEqual({ status: 'accepted' })
    row = await waitFor('the daily row', async () => rowsOf((await mock.state()).sheets.AdsDaily)[0])
    state = await mock.state()
  })

  it('refuses a caller without the webhook key', async () => {
    const res = await postWebhook('ads-report/run', { date: '2026-11-05' }, 'wrong')
    expect(res.status).toBe(403)
    expect(res.text).not.toContain('spend')
  })

  it('pulls campaign insights and the prior day from the Meta API', async () => {
    const calls = await mock.requests('meta')
    expect(calls).toHaveLength(2)
    expect(calls[0]?.query).toMatchObject({ level: 'campaign', time_range: '{"since":"2026-11-05","until":"2026-11-05"}' })
    expect(calls[1]?.query).toMatchObject({ level: 'account', time_range: '{"since":"2026-11-04","until":"2026-11-04"}' })
  })

  it('computes KPIs and logs the day to Sheets', () => {
    expect(row.date).toBe('2026-11-05')
    expect(row.headline).toMatch(/^Ads on 2026-11-05: /)
    expect(Number(row.spend)).toBeGreaterThan(0)
    expect(Number(row.roas)).toBeCloseTo(Number(row.revenue) / Number(row.spend), 1)
  })

  it('sends the note to Telegram and email', () => {
    expect(state.telegram.messages).toHaveLength(1)
    expect(state.telegram.messages[0]?.text).toContain(`<b>${row.headline}</b>`)
    expect(state.mail.sent).toHaveLength(1)
    expect(state.mail.sent[0]?.to).toBe('owner@larchmere-goods.test')
    expect(state.mail.sent[0]?.text).toContain('Retargeting - Cart Abandoners')
    expect(state.llm.calls.map((c) => c.task)).toEqual(['ads summary'])
  })
})
