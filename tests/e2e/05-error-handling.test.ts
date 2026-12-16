import { beforeEach, describe, expect, it } from 'vitest'
import { SAMPLE_PAYLOADS } from '../../src/samples/payloads.ts'
import { WORKFLOW_IDS } from '../../src/workflows/ids.ts'
import { executionsOf, mock, n8nUrl, postWebhook, rowsOf, settle, waitFor } from './helpers.ts'

describe('global error workflow', () => {
  beforeEach(() => mock.reset())

  it('retries a transient failure with backoff and the retry finishes the run', async () => {
    // The first append to the Leads sheet drops the connection; the next one works.
    await mock.fault({ service: 'sheets', pathIncludes: 'Leads', status: 'reset', times: 1 })
    const startedAt = new Date(Date.now() - 2000).toISOString()
    await postWebhook('lead-capture', SAMPLE_PAYLOADS.leadCold)

    const row = await waitFor('Leads row written by the retry', async () =>
      rowsOf((await mock.state()).sheets.Leads).find((r) => r.email === SAMPLE_PAYLOADS.leadCold.email),
    )
    expect(row.status).toBe('nurture')

    const { failed, retried } = await waitFor('the retried run to finish', async () => {
      const runs = (await executionsOf(WORKFLOW_IDS.leadCapture)).filter((r) => r.startedAt >= startedAt)
      const original = runs.find((r) => r.status === 'error' && !r.retryOf)
      const retry = runs.find((r) => r.retryOf === original?.id && r.status === 'success')
      return original && retry ? { failed: original, retried: retry } : undefined
    })
    expect(retried.mode).toBe('retry')
    await settle()

    const state = await mock.state()
    const retryLog = rowsOf(state.sheets.RetryLog)
    expect(retryLog).toHaveLength(1)
    expect(retryLog[0]).toMatchObject({ root_execution_id: failed?.id, attempt: '1', node: 'Sheets: log lead' })
    expect(rowsOf(state.sheets.DeadLetter)).toHaveLength(0)
    expect(state.slack.messages).toHaveLength(0)
    // The retry starts at the failed node: the lead was qualified once, not twice.
    expect(state.llm.calls.filter((c) => c.task === 'lead qualification')).toHaveLength(1)
    expect(state.mail.drafts).toHaveLength(1)
  })

  it('sends a permanent failure straight to the dead-letter log and alerts with the execution link', async () => {
    await mock.fault({
      service: 'meta',
      status: 400,
      times: 6,
      body: { error: { message: 'Invalid OAuth access token - Cannot parse access token', type: 'OAuthException', code: 190 } },
    })
    await postWebhook('ads-report/run', { date: '2026-11-05' })

    const dead = await waitFor('dead-letter row', async () => rowsOf((await mock.state()).sheets.DeadLetter)[0])
    expect(dead).toMatchObject({ workflow_id: WORKFLOW_IDS.adsReport, node: 'Meta: campaign insights', reason: 'permanent error', attempts: '0' })
    expect(dead.execution_url).toBe(`${n8nUrl}/workflow/${WORKFLOW_IDS.adsReport}/executions/${dead.execution_id}`)

    const state = await waitFor('alerts', async () => {
      const s = await mock.state()
      return s.slack.messages.length === 1 && s.telegram.messages.length === 1 ? s : undefined
    })
    expect(state.slack.messages[0]?.text).toBe('Workflow failed: Daily Meta Ads report with AI summary')
    expect(JSON.stringify(state.slack.messages[0]?.blocks)).toContain(dead.execution_url)
    expect(state.telegram.messages[0]?.text).toContain(`href="${dead.execution_url}"`)
    expect(rowsOf(state.sheets.RetryLog)).toHaveLength(0)
  })

  it('gives up after the configured number of retries and dead-letters the run', async () => {
    await mock.fault({ service: 'sheets', pathIncludes: 'Leads', status: 503, times: 20 })
    await postWebhook('lead-capture', SAMPLE_PAYLOADS.leadSpam)

    const dead = await waitFor(
      'dead letter after retries',
      async () => rowsOf((await mock.state()).sheets.DeadLetter)[0],
      90_000,
    )
    expect(dead).toMatchObject({ workflow_id: WORKFLOW_IDS.leadCapture, node: 'Sheets: log spam', reason: 'gave up after 3 retries', attempts: '3' })
    const state = await mock.state()
    expect(rowsOf(state.sheets.RetryLog).map((r) => r.attempt)).toEqual(['1', '2', '3'])
    expect(state.slack.messages).toHaveLength(1)
  })
})
