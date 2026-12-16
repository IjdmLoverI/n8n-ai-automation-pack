# Global error handler

File: [`workflows/05-error-handler.json`](../../workflows/05-error-handler.json) · id `packErrorHandler`

## What it does

Every other workflow in the pack has this one as its *error workflow* (`settings.errorWorkflow`). When a
production run fails, n8n starts it with the failed execution's id, URL, last node and error.

1. **Classify failure** decides whether a retry is safe. Only failures where the request certainly did not
   take effect are retried: connection refused or reset, `429 Too Many Requests`, `503 Service Unavailable`.
   A `500`, `502`, `504` or a timeout after a write may have gone through, so those are not retried
   automatically; they are dead-lettered with the note "check for duplicates before re-running".
   Manual test runs are never retried.
2. **n8n API: list failed runs** and **Count attempts** count earlier retries of the same original run
   (executions whose `retryOf` is that run). Counting from n8n, not from a spreadsheet, keeps the loop working
   even when the service that failed is the spreadsheet.
3. Retry: a row in *RetryLog*, then **Back off** waits `ERROR_RETRY_BASE_SECONDS × 2^attempt` seconds, then
   **n8n API: retry execution** calls `POST /executions/<original>/retry`. n8n resumes from the failed node,
   so steps that already succeeded (an AI call, a Slack alert) are not repeated. The call sends an
   `Idempotency-Key`, so a repeated request cannot start the same retry twice.
4. No retry, or `ERROR_RETRY_MAX_ATTEMPTS` reached: a row in *DeadLetter* (workflow, execution link, node,
   error, reason, attempts), then a Slack alert and a Telegram alert with a link to the failed execution.

Retries of a retry always restart from the original failed run, so the attempt count stays correct.

## Trigger

**Error Trigger**. n8n runs it for any workflow that names it in its settings. In n8n 2.x it must be
published (active) like any other workflow, otherwise n8n logs "is not active and cannot be executed" and skips it.

## Settings

`SHEETS_BASE_URL`, `SHEETS_SPREADSHEET_ID`, `SLACK_WEBHOOK_URL`, `TELEGRAM_CHAT_ID`, `N8N_API_BASE_URL`,
`ERROR_RETRY_BASE_SECONDS` (demo 5, tests 1, production 30-60), `ERROR_RETRY_MAX_ATTEMPTS` (default 3).

## Credentials

| Credential | Type | Used by |
| --- | --- | --- |
| Pack - n8n API key | Header Auth (`X-N8N-API-KEY`) | listing failed runs, retrying |
| Pack - Google Sheets token | Header Auth | RetryLog and DeadLetter rows |
| Pack - Telegram bot | Telegram | failure alert |

The n8n API key needs the `execution:list`, `execution:read` and `execution:retry` scopes. On n8n Cloud the
public API is available on paid plans; see the [client handover](../client-handover.md).

## Sample payloads

[`samples/05-error-handler/`](../../samples/05-error-handler/) holds fault-injection requests for the mock
inspector (`POST http://127.0.0.1:3202/__inspector/api/faults`):

- `fault-crm-503-once.json` - one `503` from the CRM (retried)
- `fault-sheets-reset-twice.json` - two dropped connections on the Leads sheet (retried twice)
- `fault-meta-400-permanent.json` - an invalid Meta token (dead-lettered at once)

## Screenshot

![Error handler canvas](../screenshots/05-error-handler-canvas.png)

An execution of the handler after a permanent failure:

![Error handler execution](../screenshots/execution-error-handler.png)
