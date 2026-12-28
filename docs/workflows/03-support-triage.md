# Support triage with human approval

File: [`workflows/03-support-triage.json`](../../workflows/03-support-triage.json) · id `packSupportTria3`

## What it does

1. A helpdesk or contact form posts a ticket. Invalid tickets get `400`; valid ones `202` with the ticket id.
2. **AI: triage ticket** classifies `category` (billing, shipping, technical, account, feedback, other),
   `urgency` (low, normal, high, critical), `sentiment` and the customer's `language`, with a one-line summary.
3. **AI: draft reply** writes the answer in the customer's language and follows the policy in the prompt
   (refunds for duplicate charges, reshipping late parcels, account changes only from the registered address).
4. **Route ticket** (Switch) picks the Slack channel: high or critical urgency to the urgent channel,
   billing to the billing channel, everything else to the support channel.
5. The ticket summary is posted with `chat.postMessage`; the draft goes into its thread with a link to a review
   form. Link previews are off. A Slack answer with `ok: false` stops the run with an error, so it reaches the
   error workflow.
6. **Wait for approval** pauses the execution for up to 48 hours. The link (signed n8n resume URL) opens a form with
   the draft and the choice **Approve and send** or **Reject**. Only submitting the form decides; opening the link
   does not. The first answer counts, later ones change nothing.
7. Approved: the reply is emailed to the customer and the thread gets a note. Rejected or expired: nothing is
   sent and the thread says so.

## Trigger

`POST /webhook/support-ticket` with JSON: `customer_email` and `body` (required), `subject`, `customer_name`, `id`.
The caller must send the `X-Webhook-Key` header; without it n8n answers `403`.

## Settings

`SLACK_API_BASE_URL`, `SLACK_URGENT_CHANNEL`, `SLACK_BILLING_CHANNEL`, `SLACK_SUPPORT_CHANNEL`, `MAIL_BASE_URL`, `MAIL_FROM`.

## Credentials

| Credential | Type | Used by |
| --- | --- | --- |
| Pack - Anthropic | Anthropic | triage and reply draft |
| Pack - Slack bot token | Header Auth (`Authorization: Bearer xoxb-…`) | ticket and thread messages |
| Pack - Mail API token | Header Auth | sending the approved reply |
| Pack - Webhook key | Header Auth (`X-Webhook-Key`) | the helpdesk webhook |

The Slack app needs the `chat:write` scope and must be invited to the three channels.

## Sample payloads

In [`samples/03-support-triage/`](../../samples/03-support-triage/):

- `billing-en.json` - double charge, angry, English → urgent channel
- `shipping-es.json` - late parcel in Spanish → support channel, Spanish draft
- `technical-de.json` - login problem in German → support channel, German draft
- `invalid-ticket.json` - no email → `400`

```bash
curl -X POST http://localhost:5679/webhook/support-ticket \
  -H "x-webhook-key: demo-webhook-key" -H "content-type: application/json" -d @samples/03-support-triage/billing-en.json
```

## Screenshot

![Support triage canvas](../screenshots/03-support-triage-canvas.png)
