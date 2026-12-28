# Lead capture with AI qualification

File: [`workflows/01-lead-capture.json`](../../workflows/01-lead-capture.json) · id `packLeadCapture1`

## What it does

1. Receives a lead from a website form (webhook) or from the hosted n8n form.
2. Validates and trims the fields. Bots that fill the hidden `website` field are marked as spam.
   Invalid payloads get `400` with a list of errors; valid ones get `202` right away.
3. **AI: qualify lead** (Basic LLM Chain + Anthropic Chat Model + Structured Output Parser) returns strict JSON:
   `score` (0-100), `intent` (purchase, pricing, demo, partnership, support, job, spam, other), `summary` and `signals`.
4. Spam goes straight to the *Leads* sheet with status `spam`. Nothing else happens.
5. The CRM contact is upserted, deduplicated by email: search by email, then update or create.
   If two submissions race past the search, HubSpot answers `409 Contact already exists. Existing ID: …`;
   the workflow reads that id and updates the existing contact instead of failing.
6. Leads at or above `HOT_LEAD_SCORE` (default 70) get a deal associated with the contact, a Slack alert
   (incoming webhook) and a Telegram alert (HTML); user input is escaped in both. The deal gets an amount when the
   budget field names one (`$25,000`, `12k`); a range or several numbers leave it empty.
7. Every lead is appended to the *Leads* sheet as plain text, with score, intent, summary, CRM id, status and
   execution id.
8. **AI: draft reply** writes a short first reply, saved as a draft in the mailbox for a person to send.

## Trigger

| Trigger | How to call it |
| --- | --- |
| Webhook | `POST /webhook/lead-capture` with JSON: `name`, `email`, `message` (required), `company`, `phone`, `budget`, `source`, and a hidden `website` honeypot field |
| Hosted form | `GET /form/lead-form` shows the form; submitting it starts the same flow with `source: hosted-form` |

## Settings

Read in **Load settings** from environment variables: `CRM_BASE_URL`, `SHEETS_BASE_URL`, `SHEETS_SPREADSHEET_ID`,
`SLACK_WEBHOOK_URL`, `TELEGRAM_CHAT_ID`, `MAIL_BASE_URL`, `MAIL_FROM`, `HOT_LEAD_SCORE`. The model comes from `LLM_MODEL`.

## Credentials

| Credential | Type | Used by |
| --- | --- | --- |
| Pack - Anthropic | Anthropic | both AI steps |
| Pack - CRM token (HubSpot private app) | Header Auth (`Authorization: Bearer …`) | CRM nodes |
| Pack - Google Sheets token | Header Auth | Sheets nodes |
| Pack - Telegram bot | Telegram | hot lead alert |
| Pack - Mail API token | Header Auth | reply draft |

The Slack alert uses the incoming webhook URL from `SLACK_WEBHOOK_URL` (the URL itself is the secret).

HubSpot needs three custom contact properties before the first real run: `ai_lead_score` (number),
`ai_intent` (single-line text) and `ai_summary` (multi-line text). `lead_source` is optional; remove it from
**Score and route** if the portal does not have it.

## Sample payloads

In [`samples/01-lead-capture/`](../../samples/01-lead-capture/):

- `hot-lead.json` - detailed B2B request with budget and deadline (score ≥ 70, deal + alerts)
- `cold-lead.json` - short price question from a free-mail address (logged and answered, no alerts)
- `spam-lead.json` - SEO offer (logged as spam only)
- `existing-contact.json` - email already in the CRM (contact updated, not duplicated)
- `invalid-lead.json` - rejected with `400`

```bash
curl -X POST http://localhost:5679/webhook/lead-capture \
  -H "content-type: application/json" -d @samples/01-lead-capture/hot-lead.json
```

## Errors and retries

The CRM search retries on its own (read, safe to repeat). Any other failure goes to the
[global error handler](05-error-handler.md).

## Screenshot

![Lead capture canvas](../screenshots/01-lead-capture-canvas.png)
