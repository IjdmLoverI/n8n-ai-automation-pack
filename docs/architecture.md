# Architecture and real providers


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

