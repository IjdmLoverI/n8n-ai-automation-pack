import { code, http, ifNode, settingsNode, sticky, telegram } from '../builder/nodes.ts'
import { WorkflowBuilder, type N8nWorkflow } from '../builder/workflow.ts'
import { WORKFLOW_IDS } from './ids.ts'

const S = (key: string) => `$('Load settings').first().json.settings.${key}`
const F = "$('Classify failure').first().json"

const CLASSIFY = `
// Retry only when it is safe:
// - the request did not take effect: the connection was refused, the host name was not resolved,
//   or the service answered 429 (too many requests) or 503 (unavailable);
// - or the failed request was a read (GET), which can be repeated whatever happened.
// After a dropped connection, a timeout or another 5xx a write may have gone through already, so that
// goes to the dead-letter log.
const { execution = {}, workflow = {} } = $('On workflow error').first().json;
const error = execution.error ?? {};
// n8n puts the HTTP status or the network error code (ECONNRESET, ...) into httpCode.
const code = String(error.httpCode ?? '');
const method = String(error.context?.request?.method ?? '').toUpperCase();
const text = [error.message, error.description].filter(Boolean).join(' ');

// The text decides only when there is no code.
const notProcessed = code
  ? ['ECONNREFUSED', 'EAI_AGAIN', '429', '503'].includes(code)
  : /refused the connection|too many requests|service unavailable/i.test(text);
const ambiguous =
  !notProcessed &&
  (['500', '502', '504', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ECONNABORTED', 'ESOCKETTIMEDOUT'].includes(code) ||
    /closed unexpectedly|socket hang up|timed out|timeout/i.test(text));
const safeRead = ambiguous && ['GET', 'HEAD'].includes(method);
const retryable = (notProcessed || safeRead) && execution.mode !== 'manual';

return [{
  json: {
    workflowId: workflow.id ?? '',
    workflowName: workflow.name ?? 'unknown workflow',
    executionId: String(execution.id ?? ''),
    executionUrl: execution.url ?? '',
    node: execution.lastNodeExecuted ?? error.node?.name ?? 'unknown node',
    message: String(error.message ?? 'Unknown error').slice(0, 500),
    retryable,
    reason: retryable ? 'transient' : ambiguous ? 'ambiguous failure: check for duplicates before re-running' : 'permanent error',
  },
}];
`

const DECIDE = `
// A retry points (retryOf) at the failed run it continues, so the steps back to the first run are the
// attempts so far. They are counted from n8n itself, so the retry loop keeps working even when the
// service that failed is the spreadsheet.
const f = ${F};
const maxAttempts = ${S('retryMaxAttempts')};
const baseSeconds = ${S('retryBaseSeconds')};
const failedRuns = new Map(($json.data ?? []).map((run) => [String(run.id), run]));
let rootExecutionId = f.executionId;
let attempts = 0;
let counted = true;
let previous = $('On workflow error').first().json.execution?.retryOf;
while (previous && attempts < maxAttempts) {
  attempts += 1;
  rootExecutionId = String(previous);
  // Without the previous run the count is unknown, and retrying on a wrong count could go on forever.
  counted = failedRuns.has(rootExecutionId);
  previous = failedRuns.get(rootExecutionId)?.retryOf;
}
const retry = f.retryable && counted && attempts < maxAttempts;
const stopped = counted || attempts >= maxAttempts ? 'gave up after ' + attempts + ' retries' : 'could not count the earlier retries';
return [{
  json: {
    ...f,
    rootExecutionId,
    attempts,
    retry,
    delaySeconds: baseSeconds * 2 ** attempts,
    reason: f.retryable && !retry ? stopped : f.reason,
  },
}];
`

const ALERT_TEXT = `
const f = $json;
const esc = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
return [{
  json: {
    ...f,
    slack: {
      unfurl_links: false,
      unfurl_media: false,
      text: 'Workflow failed: ' + esc(f.workflowName),
      blocks: [
        { type: 'section', text: { type: 'mrkdwn', text: '*Workflow failed:* ' + esc(f.workflowName) + '\\n*Node:* ' + esc(f.node) + '\\n*Error:* ' + esc(f.message) + '\\n*Why not retried:* ' + esc(f.reason) } },
        { type: 'section', text: { type: 'mrkdwn', text: '<' + f.executionUrl + '|Open execution ' + f.executionId + '>' } },
      ],
    },
    telegram: '<b>Workflow failed:</b> ' + esc(f.workflowName) + '\\n<b>Node:</b> ' + esc(f.node) + '\\n' + esc(f.message) + '\\n' + esc(f.reason) + '\\n<a href="' + esc(f.executionUrl) + '">Open execution ' + esc(f.executionId) + '</a>',
  },
}];
`

export function errorHandler(): N8nWorkflow {
  const wf = new WorkflowBuilder({
    id: WORKFLOW_IDS.errorHandler,
    name: 'Global error handler',
    tags: ['pack-ops'],
  })

  wf.add(
    sticky(
      'About this workflow',
      [-0.2, -2.2],
      `
## Global error handler
Set as the error workflow of every workflow in the pack.
- **Transient failures** (connection refused, DNS failure, 429, 503, or any failed read): waits with exponential backoff and retries the latest failed run from the failed node through the n8n API, up to the configured number of attempts.
- **Everything else**, or when retries run out: adds a row to the *DeadLetter* sheet and alerts Slack and Telegram with a link to the execution.`,
      { width: 620, height: 240 },
      2,
    ),
  )

  const trigger = wf.add({ name: 'On workflow error', position: [0, 0], type: 'n8n-nodes-base.errorTrigger', typeVersion: 1, parameters: {} })
  const settings = wf.add(
    settingsNode('Load settings', [1, 0], [
      { key: 'sheetsBaseUrl', env: 'SHEETS_BASE_URL' },
      { key: 'spreadsheetId', env: 'SHEETS_SPREADSHEET_ID' },
      { key: 'slackWebhookUrl', env: 'SLACK_WEBHOOK_URL' },
      { key: 'telegramChatId', env: 'TELEGRAM_CHAT_ID' },
      { key: 'n8nApiBaseUrl', env: 'N8N_API_BASE_URL' },
      { key: 'retryBaseSeconds', env: 'ERROR_RETRY_BASE_SECONDS', number: true },
      { key: 'retryMaxAttempts', env: 'ERROR_RETRY_MAX_ATTEMPTS', number: true },
    ]),
  )
  const classify = wf.add(code('Classify failure', [2, 0], CLASSIFY))
  const sheetUrl = (range: string, append: boolean) =>
    `={{ ${S('sheetsBaseUrl')} }}/v4/spreadsheets/{{ ${S('spreadsheetId')} }}/values/{{ encodeURIComponent('${range}') }}${append ? ':append' : ''}`
  const readLog = wf.add(
    http('n8n API: list failed runs', [3, 0], {
      method: 'GET',
      url: `={{ ${S('n8nApiBaseUrl')} }}/executions`,
      credential: 'n8nApi',
      query: { workflowId: '={{ $json.workflowId }}', status: 'error', limit: '250' },
      retry: true,
    }),
  )
  const decide = wf.add(code('Count attempts', [4, 0], DECIDE))
  const retry = wf.add(ifNode('Retry?', [5, 0], [{ left: '={{ $json.retry }}', operator: { type: 'boolean', operation: 'true' } }]))
  const logRetry = wf.add(
    http('Sheets: log retry', [6, -0.6], {
      method: 'POST',
      url: sheetUrl('RetryLog!A:H', true),
      credential: 'sheets',
      query: { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' },
      jsonBody: "{ values: [[$now.toISO(), $json.rootExecutionId, $json.executionId, $json.workflowName, $json.node, $json.attempts + 1, $json.delaySeconds, $json.message]] }",
      // The log is for people; a failed write must not stop the retry itself.
      onError: 'continueRegularOutput',
    }),
  )
  const backoff = wf.add({
    name: 'Back off',
    position: [7, -0.6],
    type: 'n8n-nodes-base.wait',
    typeVersion: 1.1,
    webhookId: '',
    parameters: { resume: 'timeInterval', amount: "={{ $('Count attempts').first().json.delaySeconds }}", unit: 'seconds' },
  })
  const rerun = wf.add(
    http('n8n API: retry execution', [8, -0.6], {
      method: 'POST',
      url: `={{ ${S('n8nApiBaseUrl')} }}/executions/{{ $('Count attempts').first().json.executionId }}/retry`,
      credential: 'n8nApi',
      // Each failed run is retried once: if this request is repeated, n8n starts the retry only once.
      headers: { 'Idempotency-Key': "={{ 'retry-' + $('Count attempts').first().json.executionId }}" },
      jsonBody: '{ loadWorkflow: true }',
    }),
  )
  const alert = wf.add(code('Write alert', [6, 0.8], ALERT_TEXT))
  const deadLetter = wf.add(
    http('Sheets: dead-letter log', [7, 0.8], {
      method: 'POST',
      url: sheetUrl('DeadLetter!A:I', true),
      credential: 'sheets',
      query: { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' },
      jsonBody:
        "{ values: [[$now.toISO(), $json.workflowId, $json.workflowName, $json.executionId, $json.executionUrl, $json.node, $json.message, $json.reason, $json.attempts]] }",
    }),
  )
  const slack = wf.add(
    http('Slack: failure alert', [8, 0.8], { method: 'POST', url: `={{ ${S('slackWebhookUrl')} }}`, jsonBody: "$('Write alert').first().json.slack" }),
  )
  const tg = wf.add(telegram('Telegram: failure alert', [9, 0.8], { chatId: `={{ ${S('telegramChatId')} }}`, text: "={{ $('Write alert').first().json.telegram }}" }))

  wf.chain(trigger, settings, classify, readLog, decide, retry)
  wf.connect(retry, logRetry, { output: 0 })
  wf.connect(retry, alert, { output: 1 })
  wf.chain(logRetry, backoff, rerun)
  wf.chain(alert, deadLetter, slack, tg)
  return wf.build()
}
