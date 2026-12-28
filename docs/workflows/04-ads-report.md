# Daily Meta Ads report with AI summary

File: [`workflows/04-ads-report.json`](../../workflows/04-ads-report.json) · id `packAdsReport004`

## What it does

1. Runs every day at 07:30 (workflow timezone) for yesterday, or on demand for any date.
2. Pulls campaign-level insights for the day and account-level totals for the day before from the Meta
   Marketing API (`/act_<id>/insights`). Both reads retry on their own.
3. **Compute KPIs** (Code) turns the Graph API strings into numbers and computes spend, impressions, clicks,
   CTR, CPC, purchases, CPA, revenue and ROAS per campaign and in total, plus the prior-day totals.
4. **AI: write summary** returns a headline, highlights and next steps, using only those numbers.
5. The note goes to Telegram (HTML, escaped) and by email with a per-campaign table; the day's totals are
   appended to the *AdsDaily* sheet.
6. The on-demand webhook answers `202` at once and never returns the numbers; the report goes to Telegram and email.

## Trigger

| Trigger | Notes |
| --- | --- |
| Schedule | cron `30 7 * * *` |
| Webhook | `POST /webhook/ads-report/run` with optional `{ "date": "YYYY-MM-DD" }` for backfills; needs the `X-Webhook-Key` header |

## Settings

`META_GRAPH_BASE_URL`, `META_API_VERSION`, `META_AD_ACCOUNT_ID`, `TELEGRAM_CHAT_ID`, `MAIL_BASE_URL`, `MAIL_FROM`,
`ADS_REPORT_EMAIL`, `SHEETS_BASE_URL`, `SHEETS_SPREADSHEET_ID`.

## Credentials

| Credential | Type | Used by |
| --- | --- | --- |
| Pack - Meta Marketing API token | Header Auth (`Authorization: Bearer <system user token>`) | insights |
| Pack - Anthropic | Anthropic | summary |
| Pack - Telegram bot | Telegram | report message |
| Pack - Mail API token | Header Auth | report email |
| Pack - Google Sheets token | Header Auth | KPI log |
| Pack - Webhook key | Header Auth (`X-Webhook-Key`) | the on-demand webhook |

## Sample payloads

In [`samples/04-ads-report/`](../../samples/04-ads-report/): `run-for-date.json` (fixed date, used by the tests)
and `run-for-yesterday.json` (empty body).

```bash
curl -X POST http://localhost:5679/webhook/ads-report/run \
  -H "x-webhook-key: demo-webhook-key" -H "content-type: application/json" -d @samples/04-ads-report/run-for-date.json
```

The mock returns deterministic numbers for four fictional campaigns, so the same date always gives the same report.

## Screenshot

![Ads report canvas](../screenshots/04-ads-report-canvas.png)
