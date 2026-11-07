import { asRecord, bearerToken, json, Router, text } from '../http.ts'
import { now, type MockService } from '../service.ts'

/** Slack incoming webhooks plus the chat.postMessage Web API method (needed for threads). */

export interface SlackMessage {
  ts: string
  channel: string
  via: 'webhook' | 'api'
  text: string
  blocks?: unknown
  thread_ts?: string
}

const CHANNELS: Record<string, string> = {
  '#alerts': 'C0DEMOALERT',
  '#sales': 'C0DEMOSALES',
  '#support': 'C0DEMOSUPPORT',
  '#support-urgent': 'C0DEMOURGENT',
  '#billing': 'C0DEMOBILLING',
  '#marketing': 'C0DEMOMKTG',
  '#finance': 'C0DEMOFIN',
}
const WEBHOOK_CHANNEL = '#alerts'

export function createSlackService(botToken: string, webhookPath: string): MockService & { messages: SlackMessage[] } {
  const messages: SlackMessage[] = []
  let tick = 0

  function nextTs(): string {
    tick += 1
    return `${Math.floor(now().getTime() / 1000)}.${String(tick).padStart(6, '0')}`
  }

  function resolveChannel(input: string): string | undefined {
    if (CHANNELS[input]) return CHANNELS[input]
    if (CHANNELS[`#${input}`]) return CHANNELS[`#${input}`]
    return Object.values(CHANNELS).includes(input) ? input : undefined
  }

  function messageText(body: Record<string, unknown>): string | undefined {
    if (typeof body.text === 'string' && body.text.trim()) return body.text
    if (Array.isArray(body.blocks) && body.blocks.length) return '[blocks]'
    return undefined
  }

  const router = new Router()

  router.post('/services/*path', (req) => {
    if (req.params.path !== webhookPath) return text(404, 'no_service')
    const body = asRecord(req.body)
    const content = messageText(body)
    if (!content) return text(400, 'no_text')
    messages.push({ ts: nextTs(), channel: CHANNELS[WEBHOOK_CHANNEL] ?? WEBHOOK_CHANNEL, via: 'webhook', text: content, blocks: body.blocks })
    return text(200, 'ok')
  })

  router.post('/api/chat.postMessage', (req) => {
    if (bearerToken(req.headers) !== botToken) return json(200, { ok: false, error: 'invalid_auth' })
    const body = asRecord(req.body)
    const channel = resolveChannel(String(body.channel ?? ''))
    if (!channel) return json(200, { ok: false, error: 'channel_not_found' })
    const content = messageText(body)
    if (!content) return json(200, { ok: false, error: 'no_text' })
    const threadTs = typeof body.thread_ts === 'string' && body.thread_ts ? body.thread_ts : undefined
    if (threadTs && !messages.some((m) => m.ts === threadTs && m.channel === channel)) {
      return json(200, { ok: false, error: 'thread_not_found' })
    }
    const message: SlackMessage = { ts: nextTs(), channel, via: 'api', text: content, blocks: body.blocks, thread_ts: threadTs }
    messages.push(message)
    return json(200, {
      ok: true,
      channel,
      ts: message.ts,
      message: { type: 'message', text: content, ts: message.ts, thread_ts: threadTs, bot_id: 'B0DEMOBOT' },
    })
  })

  router.post('/api/auth.test', (req) =>
    bearerToken(req.headers) === botToken
      ? json(200, { ok: true, team: 'Demo Workspace', user: 'ops-bot', team_id: 'T0DEMO', user_id: 'U0DEMOBOT' })
      : json(200, { ok: false, error: 'invalid_auth' }),
  )

  return {
    name: 'slack',
    prefix: '/slack',
    router,
    messages,
    reset: () => {
      messages.length = 0
      tick = 0
    },
    snapshot: () => ({
      channels: Object.fromEntries(Object.entries(CHANNELS).map(([name, id]) => [name, id])),
      messages,
    }),
  }
}
