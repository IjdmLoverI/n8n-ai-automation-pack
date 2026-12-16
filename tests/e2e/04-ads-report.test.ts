import { beforeAll, describe, expect, it } from 'vitest'
import { mock, postWebhook, rowsOf, type MockState } from './helpers.ts'

interface ReportResult {
  date: string
  headline: string
  totals: { spend: number; revenue: number; roas: number; conversions: number }
}

describe('scheduled ads report (run on demand for a fixed date)', () => {
  let result: ReportResult
  let state: MockState

  beforeAll(async () => {
    await mock.reset()
    const res = await postWebhook<ReportResult>('ads-report/run', { date: '2026-11-05' })
    expect(res.status).toBe(200)
    result = res.body
    state = await mock.state()
  })

  it('pulls campaign insights and the prior day from the Meta API', async () => {
    const calls = await mock.requests('meta')
    expect(calls).toHaveLength(2)
    expect(calls[0]?.query).toMatchObject({ level: 'campaign', time_range: '{"since":"2026-11-05","until":"2026-11-05"}' })
    expect(calls[1]?.query).toMatchObject({ level: 'account', time_range: '{"since":"2026-11-04","until":"2026-11-04"}' })
  })

  it('computes KPIs and returns the summary to the caller', () => {
    expect(result.date).toBe('2026-11-05')
    expect(result.headline).toMatch(/^Ads on 2026-11-05: /)
    expect(result.totals.spend).toBeGreaterThan(0)
    expect(result.totals.roas).toBeCloseTo(result.totals.revenue / result.totals.spend, 2)
  })

  it('sends the note to Telegram and email and logs the day to Sheets', () => {
    expect(state.telegram.messages).toHaveLength(1)
    expect(state.telegram.messages[0]?.text).toContain(`<b>${result.headline}</b>`)
    expect(state.mail.sent).toHaveLength(1)
    expect(state.mail.sent[0]?.to).toBe('owner@larchmere-goods.test')
    expect(state.mail.sent[0]?.text).toContain('Retargeting - Cart Abandoners')
    const [row] = rowsOf(state.sheets.AdsDaily)
    expect(row).toMatchObject({ date: '2026-11-05', headline: result.headline })
    expect(Number(row?.spend)).toBeCloseTo(result.totals.spend, 2)
    expect(state.llm.calls.map((c) => c.task)).toEqual(['ads summary'])
  })
})
