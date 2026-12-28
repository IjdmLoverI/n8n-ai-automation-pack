import type { CredentialRef } from './workflow.ts'

/**
 * Credentials the workflows reference. The ids and names are the same in demo and production:
 * the harness imports demo values that point at the mocks, and a client edits the same credentials
 * (or creates ones with these names) to switch to the real services.
 */
export const CREDENTIALS = {
  anthropic: { id: 'packCredAnthropc', name: 'Pack - Anthropic', type: 'anthropicApi' },
  openai: { id: 'packCredOpenAiAp', name: 'Pack - OpenAI', type: 'openAiApi' },
  telegram: { id: 'packCredTelegram', name: 'Pack - Telegram bot', type: 'telegramApi' },
  crm: { id: 'packCredCrmToken', name: 'Pack - CRM token (HubSpot private app)', type: 'httpHeaderAuth' },
  sheets: { id: 'packCredSheetsTk', name: 'Pack - Google Sheets token', type: 'httpHeaderAuth' },
  slackBot: { id: 'packCredSlackBot', name: 'Pack - Slack bot token', type: 'httpHeaderAuth' },
  meta: { id: 'packCredMetaAdsT', name: 'Pack - Meta Marketing API token', type: 'httpHeaderAuth' },
  mail: { id: 'packCredMailApiT', name: 'Pack - Mail API token', type: 'httpHeaderAuth' },
  n8nApi: { id: 'packCredN8nApiKy', name: 'Pack - n8n API key', type: 'httpHeaderAuth' },
  webhook: { id: 'packCredWebhookK', name: 'Pack - Webhook key', type: 'httpHeaderAuth' },
} satisfies Record<string, CredentialRef>

export type CredentialKey = keyof typeof CREDENTIALS
