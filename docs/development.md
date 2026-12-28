# Development without Docker

Everything runs in Docker with `docker compose up` (see the README). To work on the code on your own machine you need Node 24 (n8n 2.50 needs `>=24`) and Chrome for the UI tests.


```bash
npm ci                 # project tooling
npm run setup:n8n      # n8n 2.50.20 into tools/n8n (large; node_modules is gitignored)
npm run build:workflows
npm run demo           # mocks on :3202, n8n on :5679, workflows imported and active
```

`npm run demo` creates a local owner on the first start (`owner@automation-pack.test`, password in
`.env.example`), creates an API key, imports the demo credentials and the workflows with the n8n CLI, publishes
them and puts two sample invoices in the mock mailbox. Then:

```bash
curl -X POST http://localhost:5679/webhook/lead-capture -H "content-type: application/json" -d @samples/01-lead-capture/hot-lead.json
curl -X POST http://localhost:5679/webhook/invoice-inbox/check -H "x-webhook-key: demo-webhook-key"
curl -X POST http://localhost:5679/webhook/support-ticket -H "x-webhook-key: demo-webhook-key" -H "content-type: application/json" -d @samples/03-support-triage/billing-en.json
curl -X POST http://localhost:5679/webhook/ads-report/run -H "x-webhook-key: demo-webhook-key" -H "content-type: application/json" -d @samples/04-ads-report/run-for-date.json
```

…and watch the results at <http://127.0.0.1:3202/__inspector/> or in the n8n editor at <http://localhost:5679>.
n8n keeps its data in `.n8n/` (SQLite); telemetry, version checks, templates and personalization are off.

n8n loads a few thousand files when it starts. Where an antivirus scans every file on access, starting n8n
and each n8n CLI command take minutes instead of seconds (about 5 minutes per start on the Windows laptop this
was built on); excluding the project folder from on-access scanning brings that back to normal.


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

