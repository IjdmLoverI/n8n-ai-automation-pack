/**
 * Demo-mode values shared by the mock services and the credentials the harness imports into n8n.
 * None of these are secrets: they only unlock the local mocks. Real values go into n8n credentials.
 */
export interface DemoConfig {
  mockPort: number
  mockBaseUrl: string
  tokens: {
    crm: string
    sheets: string
    slackBot: string
    slackWebhookPath: string
    telegram: string
    meta: string
    mail: string
    anthropic: string
    openai: string
    webhook: string
  }
  telegramChatId: string
  spreadsheetId: string
  metaAdAccountId: string
}

export function loadDemoConfig(env: NodeJS.ProcessEnv = process.env): DemoConfig {
  const mockPort = Number(env.MOCK_PORT ?? 3202)
  return {
    mockPort,
    mockBaseUrl: env.MOCK_BASE_URL ?? `http://127.0.0.1:${mockPort}`,
    tokens: {
      crm: env.DEMO_CRM_TOKEN ?? 'demo-crm-token',
      sheets: env.DEMO_SHEETS_TOKEN ?? 'demo-sheets-token',
      slackBot: env.DEMO_SLACK_BOT_TOKEN ?? 'xoxb-demo-bot-token',
      slackWebhookPath: env.DEMO_SLACK_WEBHOOK_PATH ?? 'T0DEMO/B0DEMO/demo-webhook-secret',
      telegram: env.DEMO_TELEGRAM_TOKEN ?? '100200300:demo-telegram-token',
      meta: env.DEMO_META_TOKEN ?? 'demo-meta-token',
      mail: env.DEMO_MAIL_TOKEN ?? 'demo-mail-token',
      anthropic: env.DEMO_ANTHROPIC_KEY ?? 'demo-anthropic-key',
      openai: env.DEMO_OPENAI_KEY ?? 'demo-openai-key',
      webhook: env.DEMO_WEBHOOK_KEY ?? 'demo-webhook-key',
    },
    telegramChatId: env.TELEGRAM_CHAT_ID ?? '-1001234567890',
    spreadsheetId: env.SHEETS_SPREADSHEET_ID ?? 'demo-ops-workbook',
    metaAdAccountId: env.META_AD_ACCOUNT_ID ?? '1029384756',
  }
}
