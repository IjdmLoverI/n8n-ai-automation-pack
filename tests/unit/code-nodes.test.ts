import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { buildAllWorkflows, WORKFLOW_IDS } from '../../src/workflows/index.ts'

type Json = Record<string, unknown>

/** Runs the JavaScript of one Code node with the given $json and the first item of the nodes it refers to. */
function runCode<T>(workflowId: string, nodeName: string, input: { json?: Json; nodes?: Record<string, Json> }): T {
  const node = buildAllWorkflows()
    .find((w) => w.workflow.id === workflowId)
    ?.workflow.nodes.find((n) => n.name === nodeName)
  const $ = (name: string) => {
    const json = input.nodes?.[name]
    if (!json) throw new Error(`${nodeName} reads "${name}", which this test does not provide`)
    return { first: () => ({ json }), item: { json } }
  }
  const items = runInNewContext(`(() => { ${String(node?.parameters.jsCode)}\n})()`, { $, $json: input.json ?? {} }) as [{ json: T }]
  return JSON.parse(JSON.stringify(items[0].json)) as T
}

describe('lead capture: Score and route', () => {
  interface Scored {
    deal: { amount?: number }
    alerts: { slack: { text: string; blocks: unknown }; telegram: string }
  }
  const score = (fields: Json) =>
    runCode<Scored>(WORKFLOW_IDS.leadCapture, 'Score and route', {
      json: { output: { score: 90, intent: 'purchase', summary: 'Wants <b>desks</b>' } },
      nodes: {
        'Load settings': {
          settings: { hotLeadScore: 70 },
          lead: { name: 'Ana Diaz', email: 'ana@example.test', company: '', phone: '', message: 'Hi', budget: '', source: 'website', ...fields },
        },
      },
    })

  it.each([
    ['$25,000', 25000],
    ['25 000 EUR', 25000],
    ['25.000 €', 25000],
    ['1,234.56', 1234.56],
    ['12k', 12000],
    ['1.5 million', 1500000],
    ['up to 5000', 5000],
    ['5000 for the desks', 5000],
  ])('reads "%s" as one amount', (budget, amount) => {
    expect(score({ budget }).deal.amount).toBe(amount)
  })

  it.each(['5,000-10,000', '10k-15k', '5 to 10k', '5000 100', '2 rooms, 5000 each', '10kUSD', 'not sure yet', ''])(
    'leaves the amount out for "%s"',
    (budget) => {
      expect(score({ budget }).deal.amount).toBeUndefined()
    },
  )

  it('escapes form and model text in the Slack and Telegram alerts', () => {
    const { slack, telegram } = score({ name: '<!channel> Ana', source: '<!here>' }).alerts
    expect(JSON.stringify(slack)).not.toMatch(/<!|<b>/)
    expect(slack.text).toContain('&lt;!channel&gt; Ana')
    expect(telegram).toContain('&lt;!channel&gt; Ana')
    expect(telegram).not.toContain('&amp;')
  })
})

describe('invoice inbox: Match link to invoice', () => {
  it('escapes the values that go on the HTML pages', () => {
    const invoice = 'A1<img src=x>'
    const match = runCode<{ found: boolean; invoiceNumber: string; vendor: string }>(WORKFLOW_IDS.invoiceInbox, 'Match link to invoice', {
      json: {
        values: [
          ['invoice_number', 'approval_token', 'status', 'vendor', 'total', 'currency'],
          [invoice, 'abc', 'pending_approval', '<b>Vendor</b>', '10', 'USD'],
        ],
      },
      nodes: { 'Load approval settings': { query: { invoice, token: 'abc', decision: 'approve' } } },
    })
    expect(match).toMatchObject({ found: true, invoiceNumber: 'A1&lt;img src=x&gt;', vendor: '&lt;b&gt;Vendor&lt;/b&gt;' })
  })
})

describe('error handler: Classify failure', () => {
  const classify = (httpCode: string | null, method: string, message = 'failed') =>
    runCode<{ retryable: boolean; reason: string }>(WORKFLOW_IDS.errorHandler, 'Classify failure', {
      nodes: {
        'On workflow error': {
          execution: { id: '1', mode: 'webhook', error: { message, httpCode, context: { request: { method } } } },
          workflow: { id: 'w', name: 'W' },
        },
      },
    })

  it.each(['ECONNREFUSED', 'EAI_AGAIN', '429', '503'])('retries a write after %s', (code) => {
    expect(classify(code, 'POST').retryable).toBe(true)
  })

  it.each(['ECONNRESET', 'EPIPE', 'ETIMEDOUT', '500', '502', '504'])('does not repeat a write after %s, but repeats a read', (code) => {
    expect(classify(code, 'POST')).toMatchObject({ retryable: false, reason: 'ambiguous failure: check for duplicates before re-running' })
    expect(classify(code, 'GET').retryable).toBe(true)
  })

  it('goes by the message when there is no code', () => {
    expect(classify(null, 'POST', 'socket hang up').retryable).toBe(false)
    expect(classify(null, 'POST', 'The connection to the server was closed unexpectedly').retryable).toBe(false)
    expect(classify(null, 'POST', 'Service unavailable').retryable).toBe(true)
  })

  it('trusts the code over the message', () => {
    expect(classify('502', 'POST', 'Service unavailable').retryable).toBe(false)
  })
})

describe('error handler: Count attempts', () => {
  const count = (execution: Json, failedRuns: Json[]) =>
    runCode<{ attempts: number; retry: boolean; rootExecutionId: string; reason: string }>(WORKFLOW_IDS.errorHandler, 'Count attempts', {
      json: { data: failedRuns },
      nodes: {
        'On workflow error': { execution },
        'Classify failure': { executionId: String(execution.id), rootExecutionId: String(execution.retryOf ?? execution.id), retryable: true, reason: 'transient' },
        'Load settings': { settings: { retryMaxAttempts: 3, retryBaseSeconds: 5 } },
      },
    })
  const chain = [
    { id: '14', retryOf: '12' },
    { id: '13', retryOf: null },
    { id: '12', retryOf: '10' },
    { id: '10', retryOf: null },
  ]

  it('starts at zero for a first failure', () => {
    expect(count({ id: '10' }, chain)).toMatchObject({ attempts: 0, retry: true, rootExecutionId: '10' })
  })

  it('follows retryOf back to the first run', () => {
    expect(count({ id: '14', retryOf: '12' }, chain)).toMatchObject({ attempts: 2, retry: true, rootExecutionId: '10' })
    expect(count({ id: '15', retryOf: '14' }, chain)).toMatchObject({ attempts: 3, retry: false, rootExecutionId: '10', reason: 'gave up after 3 retries' })
  })

  it('stops when an earlier run is missing, because the count is unknown', () => {
    expect(count({ id: '14', retryOf: '12' }, [])).toMatchObject({ retry: false, reason: 'could not count the earlier retries' })
  })
})
