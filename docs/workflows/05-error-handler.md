# Global error handler

File: [`workflows/05-error-handler.json`](../../workflows/05-error-handler.json) · id `packErrorHandler`

## What it does

Every other workflow in the pack has this one as its *error workflow* (`settings.errorWorkflow`). When a
production run fails, n8n starts it with the failed execution's id, URL, last node and error.

1. **Classify failure** decides whether a retry is safe. Writes are retried only when the request did not take
   effect: connection refused, DNS failure, `429 Too Many Requests`, `503 Service Unavailable`. After a dropped
   connection, a timeout, a `500`, `502` or `504` a write may have gone through, so it is not retried
   automatically; it is dead-lettered with the note "check for duplicates before re-running". Reads (`GET`) are
   retried in all these cases. Manual test runs are never retried.
2. **n8n API: list failed runs** and **Count attempts** count the earlier retries: each retry points at the run it
   continues (`retryOf`), so the steps back to the first run are the attempts. Counting from n8n, not from a
   spreadsheet, keeps the loop working even when the service that failed is the spreadsheet. If an earlier run is
   not among the last 250 failed runs, the count is unknown and the failure is dead-lettered.
3. Retry: a row in *RetryLog*, then **Back off** waits `ERROR_RETRY_BASE_SECONDS × 2^attempt` seconds, then
   **n8n API: retry execution** calls `POST /executions/<latest failed run>/retry`. n8n resumes from the failed
   node, so steps that already succeeded (an AI call, a CRM deal, a Slack alert) are not repeated. The call sends
   an `Idempotency-Key`, so a repeated request cannot start the same retry twice.
4. No retry, or `ERROR_RETRY_MAX_ATTEMPTS` reached: a row in *DeadLetter* (workflow, execution link, node,
   error, reason, attempts), then a Slack alert and a Telegram alert with a link to the failed execution.

Example: creating the deal answers `503`, the first retry creates it, then Slack answers `503`. The second retry
starts from the first retry, at the Slack step, so there is still one deal.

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
- `fault-sheets-503-twice.json` - two `503` answers from the Leads sheet (retried twice)
- `fault-meta-400-permanent.json` - an invalid Meta token (dead-lettered at once)

## Screenshot

![Error handler canvas](../screenshots/05-error-handler-canvas.png)

An execution of the handler after a permanent failure:

![Error handler execution](../screenshots/execution-error-handler.png)
