# Client handover

How to move the pack from the local demo to a client's n8n, which accounts and credentials to create,
and what it costs to run. The demo values (mock URLs, demo tokens) never go to a client instance.

## 1. What you hand over

- `workflows/*.json` - five workflows. Import the error handler first.
- This document and `docs/workflows/*.md` (one page per workflow).
- A Google Sheet with the tabs and header rows below.
- The list of credentials to create (section 4) and settings to fill in (section 5).

## 2. Import

### Self-hosted n8n (Docker, npm or a VPS)

```bash
# copy the workflows folder to the server, then
n8n import:workflow --separate --input=./workflows
```

The files carry fixed workflow ids, so the other workflows already point at the error handler
(`settings.errorWorkflow = packErrorHandler`). Re-importing overwrites instead of duplicating.
Publish (activate) all five workflows in the editor, or with `n8n publish:workflow --id=<id>` followed by a
restart. n8n 2.x runs only published workflows as error workflows, so the error handler must be published too.

### n8n Cloud

1. **Workflows > Import from file**, one file at a time, starting with `05-error-handler.json`.
2. Cloud gives imported workflows new ids. Open each of the other four workflows, then
   **Settings > Error workflow > Global error handler**.
3. n8n Cloud has no `$env`. Open the **Load settings** Code node in each workflow and replace every
   `$env.NAME` with the literal value. This is the only node that holds settings.
4. Webhook URLs change to the Cloud domain. Update the website form, the helpdesk webhook and the
   `webhookBaseUrl` setting in the invoice workflow.

## 3. Spreadsheet

One Google Sheet with these tabs. Row 1 is the header row exactly as written:

| Tab | Header row |
| --- | --- |
| Leads | received_at, name, email, company, source, score, intent, summary, crm_contact_id, status, execution_id |
| Invoices | received_at, message_id, vendor, invoice_number, issue_date, due_date, currency, subtotal, tax, total, line_items, status, issues, approval_token, decided_at |
| AdsDaily | date, spend, impressions, clicks, ctr, cpc, conversions, cpa, revenue, roas, headline |
| RetryLog | logged_at, root_execution_id, execution_id, workflow, node, attempt, delay_seconds, error |
| DeadLetter | logged_at, workflow_id, workflow, execution_id, execution_url, node, error, reason, attempts |

Keep the *Invoices* sheet private: it holds the one-time approval tokens until they are used.
Rows are written as plain text (`valueInputOption=RAW`), so a form field that starts with `=` never becomes a
formula. Dates arrive as ISO text.

## 4. Credentials

Create these in **Credentials** with exactly these names (the workflows reference them by name and id;
after a Cloud import, pick them once in each node that shows a warning).

| Credential name | n8n type | Where the value comes from |
| --- | --- | --- |
| Pack - Anthropic | Anthropic | API key from the Anthropic Console. Leave Base URL at its default. |
| Pack - OpenAI (optional) | OpenAI | Only if the client prefers OpenAI: swap the *Anthropic Chat Model* sub-nodes for *OpenAI Chat Model*. |
| Pack - CRM token (HubSpot private app) | Header Auth | HubSpot: Settings > Integrations > Private apps. Scopes `crm.objects.contacts.read/write`, `crm.objects.deals.read/write`. Header `Authorization`, value `Bearer pat-…`. |
| Pack - Google Sheets token | Header Auth, then Google Sheets OAuth2 | Google access tokens expire after an hour, so for production switch each Sheets node's *Authentication* to **Predefined credential type > Google Sheets OAuth2 API** (one dropdown per node) and connect the Google account. |
| Pack - Slack bot token | Header Auth | Slack app with the `chat:write` scope, installed to the workspace and invited to the channels. Header `Authorization`, value `Bearer xoxb-…`. |
| Pack - Telegram bot | Telegram | Token from @BotFather. Leave Base URL at its default. Add the bot to the group and use the group's chat id. |
| Pack - Meta Marketing API token | Header Auth | System user token with `ads_read` from Meta Business settings. Header `Authorization`, value `Bearer EAA…`. |
| Pack - Mail API token | Header Auth | Only if the client uses an HTTP mail API; with IMAP/SMTP see [Mail](#mail). |
| Pack - n8n API key | Header Auth | n8n: Settings > n8n API > Create API key (scopes `execution:list`, `execution:read`, `execution:retry`). Header `X-N8N-API-KEY`. |
| Pack - Webhook key | Header Auth | A long random value you make up. Header `X-Webhook-Key`. The helpdesk and anyone who starts the invoice check or the ads report by hand must send it. |

The Slack incoming webhook URL (lead and failure alerts) is not a credential: put it in the
`SLACK_WEBHOOK_URL` setting. Treat it as a secret.

### Mail

The mock mail API stands in for IMAP and SMTP so the demo runs without a mail server. In production:

| Demo node | Replace with |
| --- | --- |
| Invoice inbox: *Every 5 minutes* + *Mail: fetch new invoices* + *Mail: download attachment* | **Email Trigger (IMAP)** with *Download attachments* on, watching the invoices folder. It emits one item per mail with binary `attachment_0…`; point **Read PDF text** at that property. Or the Gmail / Outlook trigger. |
| *Mail: send approval request*, *Mail: send approved reply*, *Mail: send report* | **Send Email** (SMTP credential) or the Gmail / Outlook *Send* operation. |
| Lead capture: *Mail: save reply draft* | Gmail or Outlook *Create draft*. |

Field names stay the same (`to`, `subject`, `text`), so only the node and its credential change.

## 5. Settings

Self-hosted: set these environment variables on the n8n container and keep
`N8N_BLOCK_ENV_ACCESS_IN_NODE=false` (n8n 2.x blocks `$env` by default). n8n Cloud: type the values into
each **Load settings** node instead.

| Setting | Production value |
| --- | --- |
| `CRM_BASE_URL` | `https://api.hubapi.com` |
| `SHEETS_BASE_URL` | `https://sheets.googleapis.com` |
| `SHEETS_SPREADSHEET_ID` | the id in the sheet's URL |
| `SLACK_WEBHOOK_URL` | the incoming webhook URL for the alerts channel |
| `SLACK_API_BASE_URL` | `https://slack.com/api` |
| `SLACK_FINANCE_CHANNEL`, `SLACK_SUPPORT_CHANNEL`, `SLACK_URGENT_CHANNEL`, `SLACK_BILLING_CHANNEL` | channel names or ids |
| `TELEGRAM_CHAT_ID` | the group chat id |
| `META_GRAPH_BASE_URL` | `https://graph.facebook.com` |
| `META_API_VERSION` | the current Marketing API version, e.g. `v23.0` |
| `META_AD_ACCOUNT_ID` | the number after `act_` |
| `MAIL_BASE_URL`, `MAIL_FROM` | the mail API, or remove after switching to IMAP/SMTP nodes |
| `INVOICE_APPROVER_EMAIL`, `ADS_REPORT_EMAIL` | people who receive approvals and reports |
| `HOT_LEAD_SCORE` | 70 to start; tune after two weeks of real leads |
| `N8N_API_BASE_URL` | `https://<n8n host>/api/v1` |
| `ERROR_RETRY_BASE_SECONDS`, `ERROR_RETRY_MAX_ATTEMPTS` | 30 and 3 |
| `LLM_MODEL` | `claude-opus-5-5` (default) or `claude-haiku-5-5` for lower cost |

## 6. Before going live

1. `npm run prompt-check` with the client's `ANTHROPIC_API_KEY` in `.env`: every prompt is sent to the real
   model and the answers are checked against the workflow schemas. It costs a few cents.
2. Run each workflow once from the editor with a sample payload from `samples/`.
3. Force one failure (for example a wrong Meta token) and check that the dead-letter row and the alerts arrive.
4. Check who can call the webhooks. *Helpdesk webhook*, *Check inbox now* and *Run report now* answer `403` without
   the **Pack - Webhook key** header; set your own value and give it to the helpdesk. *Website form webhook* and the
   hosted form stay open because the public uses them: add a rate limit in the reverse proxy.
5. Open one approval link and check that nothing happens until the button is pressed.
6. Turn on the schedules last.

## 7. Running costs (estimates)

Prices change; check the providers' pages before quoting. Figures below are for the default settings.

**n8n.** Self-hosted on a small VPS (2 vCPU, 4 GB RAM) costs roughly USD 10-25 per month plus a few hours of
upkeep. n8n Cloud is priced by executions per month; a small business running this pack (a few hundred leads
and tickets, about 9,000 scheduled invoice checks and 30 reports) fits the lower paid tiers. The 5-minute
invoice poll is most of those executions: every 15 minutes cuts it to about 3,000.

**AI tokens** (Claude API list prices: Opus 5.5 USD 4 / 20 per million input / output tokens, Haiku 5.5
USD 0.10 / 0.50). Typical sizes per run, with a margin for adaptive thinking:

| Step | Input tokens | Output tokens | Opus 5.5 | Haiku 5.5 |
| --- | --- | --- | --- | --- |
| Lead: qualify + draft reply | ~1,500 | ~800 | ~USD 0.022 | ~USD 0.0006 |
| Invoice extraction (1 page) | ~1,200 | ~900 | ~USD 0.023 | ~USD 0.0006 |
| Support: triage + reply | ~1,600 | ~1,000 | ~USD 0.026 | ~USD 0.0007 |
| Daily ads summary | ~1,200 | ~600 | ~USD 0.017 | ~USD 0.0004 |

Example month: 500 leads, 200 invoices, 600 tickets, 30 reports is about USD 32 on Opus 5.5 or under
USD 1 on Haiku 5.5. A sensible split: Haiku for qualification, triage and extraction, Opus for the
customer-facing drafts. Change the model per AI step in its *model* sub-node.

**Other services.** HubSpot private apps work on the free CRM; Slack incoming webhooks and bots, the Telegram
Bot API, the Meta Marketing API and Google Sheets have no usage fees at this volume.
