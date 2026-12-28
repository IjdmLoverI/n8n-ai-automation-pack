import { CREDENTIALS } from '../builder/credentials.ts'
import type { HarnessSettings } from './env.ts'

/**
 * Demo values for every credential the workflows use. They point at the mock services, so the same
 * credential names can later be edited in n8n to hold real tokens and real base URLs.
 */
export function demoCredentials(settings: HarnessSettings, n8nApiKey: string) {
  const { tokens, mockBaseUrl } = settings.demo
  const header = (value: string, name = 'Authorization') => ({ name, value })
  const data: Record<keyof typeof CREDENTIALS, Record<string, unknown>> = {
    anthropic: { apiKey: tokens.anthropic, url: `${mockBaseUrl}/llm`, header: false },
    openai: { apiKey: tokens.openai, url: `${mockBaseUrl}/llm/v1`, header: false },
    telegram: { accessToken: tokens.telegram, baseUrl: `${mockBaseUrl}/telegram` },
    crm: header(`Bearer ${tokens.crm}`),
    sheets: header(`Bearer ${tokens.sheets}`),
    slackBot: header(`Bearer ${tokens.slackBot}`),
    meta: header(`Bearer ${tokens.meta}`),
    mail: header(`Bearer ${tokens.mail}`),
    n8nApi: header(n8nApiKey, 'X-N8N-API-KEY'),
    webhook: header(tokens.webhook, 'X-Webhook-Key'),
  }
  return Object.entries(CREDENTIALS).map(([key, ref]) => ({
    id: ref.id,
    name: ref.name,
    type: ref.type,
    data: data[key as keyof typeof CREDENTIALS],
  }))
}
