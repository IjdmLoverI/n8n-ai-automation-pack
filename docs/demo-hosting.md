# Hosting the demo for visitors

The demo needs no API keys: every outside service is a local mock, and the AI steps are answered by a
rule-based mock model. Visitors cannot run up a bill.

## What to run

```bash
docker compose up -d --build
```

One container runs n8n and the mock services. It needs about **1 GB of memory** once running
(the compose file caps it at 2 GB) and one CPU core. The first start takes 1-3 minutes while n8n creates its
database; the container turns `healthy` when every workflow is imported and published.

## Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `N8N_PORT` | `5679` | n8n editor, webhooks and the hosted form |
| `MOCK_PORT` | `3202` | mock services and the inspector page |
| `DEMO_RESET_MINUTES` | `0` | wipe the mock data every N minutes and put the two sample invoices back. Use `60` for a public demo |
| `EXECUTIONS_DATA_MAX_AGE` | `168` | hours n8n keeps its execution history. Use `1` for a public demo |

Both ports are published on `127.0.0.1` only. Put a reverse proxy (Caddy, nginx) with TLS in front.

## What to expose

- **Inspector** (`MOCK_PORT`, path `/__inspector/`): safe to show. Secrets are redacted in the request log.
  Leave `/__inspector/api/reset` reachable only if you accept that any visitor can clear the data.
- **Webhooks and forms** (`N8N_PORT`, paths `/webhook/*`, `/form/*`, `/form-waiting/*`): the workflows a visitor
  can trigger. All but the lead form need the `x-webhook-key` header; the demo key is in the README.
  Add a rate limit in the proxy (for example 30 requests a minute per address).
- **n8n editor** (`N8N_PORT`, everything else): protected by the demo owner login, whose password is in the
  README. Do not expose it to strangers; they could edit the workflows. Show the editor in a call or with
  your own login instead.

## Limits built in

- Request bodies above 1 MB are refused by the mock server (`413`) and by n8n.
- The mock request log keeps the last 2000 requests; everything is in memory and disappears on restart.
- Everything a visitor submits stays in the container. Nothing is sent anywhere else. Fictional data only:
  tell visitors not to type real personal data.

## Health check

`docker compose ps` shows `healthy`. By hand: `curl http://127.0.0.1:5679/healthz/readiness` (n8n) and
`curl http://127.0.0.1:3202/health` (mocks).
