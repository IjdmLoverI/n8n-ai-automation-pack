# n8n AI Automation Pack

Five production-style n8n workflows a small business can import: AI lead qualification, an invoice inbox
with approval links, support triage with a human in the loop, a daily ads report and a global error handler
with safe retries. A local harness runs all of them end to end against mock services, so the whole pack can
be demonstrated and tested **without a single API key**.

> Demo project. The company (Larchmere Goods), the people, vendors and campaigns in it are fictional.

![Lead capture workflow in the n8n editor](docs/screenshots/01-lead-capture-canvas.png)

## Workflows

| # | Workflow | Trigger | AI step | Writes to |
| --- | --- | --- | --- | --- |
| 1 | [Lead capture with AI qualification](docs/workflows/01-lead-capture.md) | webhook, hosted form | score, intent, summary (strict JSON); reply draft | CRM contact + deal, Slack, Telegram, Sheets, mail draft |
| 2 | [Invoice inbox to accounting](docs/workflows/02-invoice-inbox.md) | schedule, webhook | field extraction from PDF text | Sheets, approval email with one-time links, Slack |
| 3 | [Support triage with human approval](docs/workflows/03-support-triage.md) | webhook | category, urgency, sentiment, language; reply in the customer's language | Slack thread, email only after approval |
| 4 | [Daily Meta Ads report](docs/workflows/04-ads-report.md) | schedule, webhook | narrative from computed KPIs | Telegram, email, Sheets |
| 5 | [Global error handler](docs/workflows/05-error-handler.md) | error trigger | - | retry via n8n API with backoff, dead-letter sheet, Slack, Telegram |

What makes them production-style rather than tutorial-style:

- **Strict outputs.** Every AI step goes through n8n's Structured Output Parser with a JSON Schema
  generated from the same zod schemas the tests use. Business rules that must not depend on a model
  (invoice arithmetic, routing, thresholds) live in Code, Switch and IF nodes.
- **Idempotency.** CRM upsert deduplicates by email and recovers from HubSpot's `409` when two submissions race.
  Mail is claimed as it is fetched. Approval links carry one-time tokens and are refused on reuse.
- **Humans approve before anything goes out** to customers (support replies) or money moves (invoices).
- **Safe retries.** The error handler retries only failures that certainly did not take effect
  (connection refused/reset, 429, 503), with exponential backoff, from the failed node, with an
  idempotency key. Everything else lands in a dead-letter sheet with a link to the execution.
- **No hardcoded endpoints or secrets.** Each workflow reads its endpoints from one *Load settings* node
  and its tokens from named credentials; switching from the mocks to real services is configuration only.
- **Prompt-injection hygiene.** Outside data is wrapped in XML tags and the prompts say it is data, not instructions.

## Screenshots

| | |
| --- | --- |
| ![Invoice inbox](docs/screenshots/02-invoice-inbox-canvas.png) Invoice inbox | ![Support triage](docs/screenshots/03-support-triage-canvas.png) Support triage |
| ![Ads report](docs/screenshots/04-ads-report-canvas.png) Ads report | ![Error handler](docs/screenshots/05-error-handler-canvas.png) Error handler |
| ![Execution](docs/screenshots/execution-lead-capture.png) A finished lead-capture execution | ![AI step](docs/screenshots/execution-ai-step.png) The AI step: prompt, system message and strict JSON output |
| ![Inspector](docs/screenshots/inspector-messages.png) Mock inspector: Slack threads and Telegram | ![Inspector sheets](docs/screenshots/inspector-sheets.png) Mock inspector: the accounting, leads and retry sheets |
| ![Hosted form](docs/screenshots/hosted-lead-form.png) Hosted n8n lead form | ![Inspector CRM](docs/screenshots/inspector-crm.png) Mock inspector: CRM state |

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    web[Website form / helpdesk]
    approver[Approver clicks a link]
  end
  subgraph n8n["n8n 2.45 (local, SQLite)"]
    lead[01 Lead capture]
    inv[02 Invoice inbox]
    sup[03 Support triage]
    ads[04 Ads report]
    err[05 Error handler]
  end
  subgraph Mocks["Mock services :3202 (demo) / real APIs (production)"]
    llm[(LLM: Anthropic Messages + OpenAI Chat)]
    crm[(HubSpot-style CRM)]
    sheets[(Google Sheets values API)]
    slack[(Slack webhook + chat.postMessage)]
    tg[(Telegram Bot API)]
    meta[(Meta Ads insights)]
    mail[(Mail inbox / outbox)]
    insp[[Inspector UI + API]]
  end
  web --> lead & sup
  approver --> inv & sup
  lead & inv & sup & ads --> llm
  lead --> crm & sheets & slack & tg & mail
  inv --> mail & sheets & slack
  sup --> slack & mail
  ads --> meta & tg & mail & sheets
  lead & inv & sup & ads -. on failure .-> err
  err -- retry --> n8napi[n8n public API]
  err --> sheets & slack & tg
  Mocks --- insp
```

- **AI nodes, not raw HTTP.** The n8n 2.45 *Anthropic* credential has a *Base URL* field, so the standard
  Basic LLM Chain + Anthropic Chat Model + Structured Output Parser nodes talk to the mock LLM in demo mode
  and to `api.anthropic.com` in production. No HTTP-node workaround was needed. The OpenAI credential has the
  same *Base URL* field, and the mock also speaks the OpenAI Chat Completions format, for clients who prefer it.
- **Mocks speak the real wire formats**: HubSpot CRM v3, Google Sheets v4 values, Slack, Telegram Bot API,
  Meta Graph insights, Anthropic Messages (with SSE streaming) and OpenAI Chat Completions. The official
  Anthropic and OpenAI SDKs are used in the tests to prove it. Errors match too: HubSpot `409` on duplicates,
  Telegram's HTML entity check, Slack `ok: false`, Meta `OAuthException 190`, and sampling parameters rejected
  for current Claude models.
- **The mock LLM is deterministic.** It recognises each prompt by its `Task:` line, reads the tagged input
  and answers with rule-based results (lead scoring, invoice field extraction from text, language detection,
  KPI narrative), following n8n's format instructions like a model would. Same input, same answer, every run.
- **Workflows are built from code** (`src/workflows/*.ts` → `workflows/*.json`) with stable node ids, so diffs
  stay readable and a static test fails if the committed JSON drifts from the source.

## Run locally

Requirements: Node 24 (n8n 2.45 needs `>=24`) and Chrome for the screenshots and UI tests. No Docker.

```bash
npm ci                 # project tooling
npm run setup:n8n      # n8n 2.45.3 into tools/n8n (large; node_modules is gitignored)
npm run build:workflows
npm run demo           # mocks on :3202, n8n on :5679, workflows imported and active
```

`npm run demo` creates a local owner on the first start (`owner@automation-pack.test`, password in
`.env.example`), creates an API key, imports the demo credentials and the workflows with the n8n CLI, publishes
them and puts two sample invoices in the mock mailbox. Then:

```bash
curl -X POST http://localhost:5679/webhook/lead-capture -H "content-type: application/json" -d @samples/01-lead-capture/hot-lead.json
curl -X POST http://localhost:5679/webhook/invoice-inbox/check
curl -X POST http://localhost:5679/webhook/support-ticket -H "content-type: application/json" -d @samples/03-support-triage/billing-en.json
curl -X POST http://localhost:5679/webhook/ads-report/run -H "content-type: application/json" -d @samples/04-ads-report/run-for-date.json
```

…and watch the results at <http://127.0.0.1:3202/__inspector/> or in the n8n editor at <http://localhost:5679>.
n8n keeps its data in `.n8n/` (SQLite); telemetry, version checks, templates and personalization are off.

n8n loads a few thousand files when it starts. Where an antivirus scans every file on access, starting n8n
and each n8n CLI command take minutes instead of seconds (about 5 minutes per start on the Windows laptop this
was built on); excluding the project folder from on-access scanning brings that back to normal.

## Demo mode and real providers

| | Demo (default) | Production |
| --- | --- | --- |
| Endpoints | `*_BASE_URL` settings point at `http://127.0.0.1:3202/...` | real API base URLs (see [handover](docs/client-handover.md#5-settings)) |
| Credentials | imported by the harness with demo tokens | the same named credentials, edited to hold real tokens |
| LLM | mock LLM, deterministic | Claude via the Anthropic credential (default `claude-opus-5-5`, `LLM_MODEL` to change) |
| Mail | HTTP inbox/outbox mock | IMAP / SMTP or Gmail / Outlook nodes ([mapping](docs/client-handover.md#mail)) |

Model choice: `claude-opus-5-5` is the default for every AI step. For high-volume classification (lead scoring,
triage, invoice extraction) `claude-haiku-5-5` is much cheaper and faster; set it per step in the step's
*model* sub-node, or globally with `LLM_MODEL`. Each step already sets an *effort* level (`low` for
classification and extraction, `medium` for customer-facing replies), because current Claude models take
effort instead of temperature.

`npm run prompt-check` sends every prompt to the configured provider and validates the answers against the
workflow schemas: the mock with no keys, Claude with `ANTHROPIC_API_KEY`, OpenAI with `OPENAI_API_KEY`. It uses
the official SDKs (`@anthropic-ai/sdk`, `openai`) and opts into Anthropic's server-side `fallbacks` for refusals.

### Environment

All variables are listed with demo values in [`.env.example`](.env.example). The main ones:

| Variable | Purpose | Demo value |
| --- | --- | --- |
| `N8N_PORT` | local n8n port | `5679` |
| `N8N_OWNER_EMAIL`, `N8N_OWNER_PASSWORD` | local test owner | see `.env.example` |
| `N8N_ENCRYPTION_KEY` | encrypts credentials in `.n8n/` | local value |
| `MOCK_PORT` | mock services port | `3202` |
| `CRM_BASE_URL`, `SHEETS_BASE_URL`, `SLACK_API_BASE_URL`, `META_GRAPH_BASE_URL`, `MAIL_BASE_URL` | endpoints read by the workflows | mock URLs |
| `SLACK_WEBHOOK_URL` | incoming webhook for alerts | mock URL |
| `SHEETS_SPREADSHEET_ID`, `TELEGRAM_CHAT_ID`, `META_AD_ACCOUNT_ID` | account identifiers | demo ids |
| `HOT_LEAD_SCORE` | alert threshold | `70` |
| `ERROR_RETRY_BASE_SECONDS`, `ERROR_RETRY_MAX_ATTEMPTS` | backoff base and retry limit | `5`, `3` |
| `LLM_MODEL` | model for every AI node | `claude-opus-5-5` |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `LLM_PROVIDER` | only for `npm run prompt-check` against a real model | empty |

## Tests

| Command | What it checks |
| --- | --- |
| `npm run lint` / `npm run typecheck` | ESLint (typescript-eslint strict), `tsc --noEmit` |
| `npm run test:static` | every workflow parses, has no secrets or hardcoded URLs, names every node, uses only pack credentials, has the error workflow set, is documented with a screenshot and samples, and matches the builder output |
| `npm run test:unit` | mock services, A1 ranges, LLM rules vs. workflow schemas, the official SDKs against the mock LLM, the provider adapters with the network mocked |
| `npm test` | end to end: starts mocks and n8n, imports and publishes the workflows, fires every trigger and asserts on what the mocks received, including retries, dead-lettering and alerts |
| `npm run test:ui` | Playwright on the mock inspector (desktop and phone), with axe: no serious or critical issues |

The end-to-end suite uses its own n8n data folder (`.n8n-test/`). If a run fails, the errors of failed
executions are saved to `.runtime/test/failed-executions.json` and the n8n log to `.runtime/test/n8n.log`.

## Project layout

```
workflows/          exported n8n workflows (generated, committed)
src/workflows/      workflow definitions in TypeScript
src/prompts/        prompts and zod schemas shared by workflows, tests and prompt-check
src/mocks/          mock services, deterministic LLM, inspector API
src/inspector/      inspector UI (plain HTML/CSS/JS)
src/harness/        n8n process, CLI import, owner/API key setup
src/llm/            Anthropic and OpenAI provider adapters (prompt-check)
samples/            request bodies for every workflow
docs/               workflow pages, client handover, screenshots
tests/              unit, static, e2e (Vitest) and ui (Playwright)
```

## License

MIT, see [LICENSE](LICENSE).
