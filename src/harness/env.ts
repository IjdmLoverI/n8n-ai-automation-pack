import { loadDemoConfig, type DemoConfig } from '../shared/demo-config.ts'
import { userFolder, type StackMode } from './paths.ts'

/** Local test owner for the n8n instance on localhost. The same values are documented in .env.example. */
export interface OwnerAccount {
  email: string
  password: string
  firstName: string
  lastName: string
}

export interface HarnessSettings {
  mode: StackMode
  n8nPort: number
  n8nUrl: string
  owner: OwnerAccount
  encryptionKey: string
  demo: DemoConfig
}

export function loadHarnessSettings(mode: StackMode, env: NodeJS.ProcessEnv = process.env): HarnessSettings {
  const n8nPort = Number(env.N8N_PORT ?? 5679)
  return {
    mode,
    n8nPort,
    n8nUrl: `http://localhost:${n8nPort}`,
    owner: {
      email: env.N8N_OWNER_EMAIL ?? 'owner@automation-pack.test',
      password: env.N8N_OWNER_PASSWORD ?? 'DemoOwner2026!',
      firstName: env.N8N_OWNER_FIRST_NAME ?? 'Demo',
      lastName: env.N8N_OWNER_LAST_NAME ?? 'Owner',
    },
    encryptionKey: env.N8N_ENCRYPTION_KEY ?? 'local-demo-encryption-key-change-me',
    demo: loadDemoConfig(env),
  }
}

/** Settings the workflows read through $env in their "Load settings" node. */
export function packSettingsEnv(settings: HarnessSettings, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const mock = settings.demo.mockBaseUrl
  const defaults: Record<string, string> = {
    CRM_BASE_URL: `${mock}/crm`,
    SHEETS_BASE_URL: `${mock}/sheets`,
    SHEETS_SPREADSHEET_ID: settings.demo.spreadsheetId,
    SLACK_WEBHOOK_URL: `${mock}/slack/services/${settings.demo.tokens.slackWebhookPath}`,
    SLACK_API_BASE_URL: `${mock}/slack/api`,
    SLACK_FINANCE_CHANNEL: '#finance',
    SLACK_SUPPORT_CHANNEL: '#support',
    SLACK_URGENT_CHANNEL: '#support-urgent',
    SLACK_BILLING_CHANNEL: '#billing',
    TELEGRAM_CHAT_ID: settings.demo.telegramChatId,
    META_GRAPH_BASE_URL: `${mock}/meta`,
    META_API_VERSION: 'v21.0',
    META_AD_ACCOUNT_ID: settings.demo.metaAdAccountId,
    MAIL_BASE_URL: `${mock}/mail`,
    MAIL_FROM: 'ops@larchmere-goods.test',
    INVOICE_APPROVER_EMAIL: 'finance.lead@larchmere-goods.test',
    ADS_REPORT_EMAIL: 'owner@larchmere-goods.test',
    HOT_LEAD_SCORE: '70',
    // n8n turns off Happy Eyeballs, so "localhost" may resolve to ::1 inside n8n; use the IPv4 address.
    N8N_API_BASE_URL: `http://127.0.0.1:${settings.n8nPort}/api/v1`,
    ERROR_RETRY_BASE_SECONDS: settings.mode === 'test' ? '1' : '5',
    ERROR_RETRY_MAX_ATTEMPTS: '3',
    LLM_MODEL: 'claude-opus-5-5',
  }
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(defaults)) out[key] = env[key] || value
  return out
}

/** Environment for the n8n process: local data folder, no telemetry, env access for the settings nodes. */
export function n8nProcessEnv(settings: HarnessSettings, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  // Test runners set NODE_ENV=test and VITEST_*; n8n treats NODE_ENV=test as its own test mode and exits.
  const inherited = Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('VITEST')))
  return {
    ...inherited,
    NODE_ENV: 'production',
    N8N_USER_FOLDER: userFolder(settings.mode),
    DB_TYPE: 'sqlite',
    N8N_PORT: String(settings.n8nPort),
    N8N_HOST: 'localhost',
    N8N_LISTEN_ADDRESS: env.BIND_HOST ?? '127.0.0.1',
    N8N_PROTOCOL: 'http',
    N8N_EDITOR_BASE_URL: settings.n8nUrl,
    N8N_WEBHOOK_URL: `${settings.n8nUrl}/`,
    N8N_ENCRYPTION_KEY: settings.encryptionKey,
    N8N_SECURE_COOKIE: 'false',
    N8N_DIAGNOSTICS_ENABLED: 'false',
    N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
    N8N_PERSONALIZATION_ENABLED: 'false',
    N8N_TEMPLATES_ENABLED: 'false',
    N8N_HIRING_BANNER_ENABLED: 'false',
    N8N_DYNAMIC_BANNERS_ENABLED: 'false',
    N8N_PUBLIC_API_SWAGGERUI_DISABLED: 'true',
    N8N_BLOCK_ENV_ACCESS_IN_NODE: 'false',
    N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS: 'false',
    // The Code node runs in a task-runner process. Its broker defaults to port 5679, which is this
    // project's n8n port, so it moves to a loopback-only port next to it.
    N8N_RUNNERS_BROKER_PORT: env.N8N_RUNNERS_BROKER_PORT ?? '15679',
    N8N_RUNNERS_BROKER_LISTEN_ADDRESS: '127.0.0.1',
    N8N_LOG_LEVEL: env.N8N_LOG_LEVEL ?? 'info',
    GENERIC_TIMEZONE: env.GENERIC_TIMEZONE ?? 'UTC',
    TZ: env.GENERIC_TIMEZONE ?? 'UTC',
    EXECUTIONS_DATA_SAVE_ON_ERROR: 'all',
    EXECUTIONS_DATA_SAVE_ON_SUCCESS: 'all',
    EXECUTIONS_DATA_SAVE_MANUAL_EXECUTIONS: 'true',
    // A public demo keeps no history for long, and a stranger cannot post a huge body.
    EXECUTIONS_DATA_PRUNE: 'true',
    EXECUTIONS_DATA_MAX_AGE: env.EXECUTIONS_DATA_MAX_AGE ?? '168',
    N8N_PAYLOAD_SIZE_MAX: env.N8N_PAYLOAD_SIZE_MAX ?? '1',
    ...packSettingsEnv(settings, env),
  }
}
