# n8n AI Automation Pack

Five ready-to-import n8n workflows with AI steps for a small business: lead qualification, an invoice inbox
with approval links, support triage with a human in the loop, a daily ads report and an error handler with
safe retries. A built-in set of mock services lets you run all of them end to end **with no API keys**.

> This is my own demo project, not client work. The company (Larchmere Goods), people, vendors and
> campaigns in it are fictional.

![Lead capture workflow in the n8n editor](docs/screenshots/01-lead-capture-canvas.png)

## Try it

You need Docker. Nothing else (no Node, no keys).

```bash
git clone https://github.com/IjdmLoverI/n8n-ai-automation-pack.git
cd n8n-ai-automation-pack
docker compose up
```

The first start builds the image and sets n8n up, which takes a few minutes. When the log says
`Press Ctrl+C to stop`, open:

| What | Address | Login |
| --- | --- | --- |
| Lead form (fills the workflow) | <http://localhost:5679/form/lead-form> | none |
| Mock inspector (what each workflow sent) | <http://localhost:3202/__inspector/> | none |
| n8n editor (the workflows) | <http://localhost:5679> | `owner@automation-pack.test` / `DemoOwner2026!` |

Submit the lead form, then open the inspector: the lead was scored by the (mock) AI, saved in the CRM,
announced in Slack and Telegram and written to a sheet. Press Ctrl+C to stop. Everything is local and
fictional, and the ports are open on `127.0.0.1` only.

## Workflows

| # | Workflow | Trigger | AI step | Writes to |
| --- | --- | --- | --- | --- |
| 1 | [Lead capture with AI qualification](docs/workflows/01-lead-capture.md) | webhook, hosted form | score, intent, summary; reply draft | CRM contact + deal, Slack, Telegram, Sheets, mail draft |
| 2 | [Invoice inbox to accounting](docs/workflows/02-invoice-inbox.md) | schedule, webhook | field extraction from PDF text | Sheets, approval email with one-time links, Slack |
| 3 | [Support triage with human approval](docs/workflows/03-support-triage.md) | webhook | category, urgency, sentiment, language; reply in the customer's language | Slack thread with a review form, email only after approval |
| 4 | [Daily Meta Ads report](docs/workflows/04-ads-report.md) | schedule, webhook | narrative from computed KPIs | Telegram, email, Sheets |
| 5 | [Global error handler](docs/workflows/05-error-handler.md) | error trigger | none | retry via the n8n API with backoff, dead-letter sheet, Slack, Telegram |

Other requests you can send once it runs (from the repository folder):

```bash
curl -X POST http://localhost:5679/webhook/lead-capture -H "content-type: application/json" -d @samples/01-lead-capture/hot-lead.json
curl -X POST http://localhost:5679/webhook/invoice-inbox/check -H "x-webhook-key: demo-webhook-key"
curl -X POST http://localhost:5679/webhook/support-ticket -H "x-webhook-key: demo-webhook-key" -H "content-type: application/json" -d @samples/03-support-triage/billing-en.json
curl -X POST http://localhost:5679/webhook/ads-report/run -H "x-webhook-key: demo-webhook-key" -H "content-type: application/json" -d @samples/04-ads-report/run-for-date.json
```

## What makes them production-style

- **Strict AI output.** Every AI step goes through n8n's Structured Output Parser with a JSON Schema built
  from the same zod schemas the tests use. Rules that must not depend on a model (invoice arithmetic,
  routing, thresholds) live in Code, Switch and IF nodes.
- **No double work.** The CRM upsert deduplicates by email and survives HubSpot's `409` when two submissions
  race. Approval links carry one-time tokens and are refused on reuse.
- **A human approves** before anything goes to a customer or any money moves. Opening an approval link only
  shows a page; the button on it decides, so a mail scanner or a chat preview cannot approve anything.
- **Safe retries.** The error handler retries only requests that did not take effect (connection refused, DNS
  failure, 429, 503) and failed reads, with exponential backoff and an idempotency key. A retry continues the
  latest failed run from the failed step, so finished steps are not repeated. The rest, such as a connection
  dropped during a write, goes to a dead-letter sheet with a link to the execution.
- **Closed webhooks.** Only the lead form is open to everyone; the other triggers need a key in a header.
- **No hardcoded endpoints or secrets.** Each workflow reads its settings from one node and its tokens from
  named credentials. Going from the mocks to real services is configuration only.
- **Prompt-injection hygiene.** Outside text is wrapped in tags and the prompts say it is data.

## How it works

```mermaid
flowchart LR
  you[Form or webhook] --> n8n[n8n: five workflows]
  n8n --> llm[Mock LLM]
  n8n --> svc[Mock CRM, Sheets, Slack, Telegram, Meta Ads, mail]
  svc --> insp[Inspector page]
```

In demo mode the "outside" services are one small Node server that speaks the real wire formats (HubSpot,
Google Sheets, Slack, Telegram, Meta Graph, Anthropic and OpenAI APIs). The mock LLM is rule-based and
deterministic: same input, same answer. To go live, change the base URLs and edit the named credentials; see
[Architecture and real providers](docs/architecture.md) and the [client handover](docs/client-handover.md).

## Tests

Counts from the last CI run: lint and types clean, `static` 67, `unit` 88, `e2e` 31, `ui` 51 (desktop and phone).
The end-to-end suite starts real n8n and the mocks, fires every trigger and asserts on what the mocks received.
CI runs the same checks on every push. Commands and details: [Development](docs/development.md).

## Limits

- The AI answers in demo mode come from rules, not from a model. Run `npm run prompt-check` with a real key to
  check the prompts against Claude or OpenAI ([how](docs/architecture.md)).
- When an invoice ends up in the dead-letter sheet, the invoices after it in the same run wait until someone
  retries that execution.
- The image is large (about 4 GB) because it contains n8n. It needs about 1 GB of memory.
- Hosting it for visitors: [docs/demo-hosting.md](docs/demo-hosting.md).

## License

MIT, see [LICENSE](LICENSE).
