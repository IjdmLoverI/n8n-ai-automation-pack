import { asRecord, json, Router } from '../http.ts'
import { now, type MockService } from '../service.ts'

/** Telegram Bot API subset: getMe and sendMessage, with Telegram's validation of chats and HTML entities. */

export interface TelegramMessage {
  message_id: number
  chat_id: string
  text: string
  parse_mode?: string
  reply_markup?: unknown
  date: number
}

const HTML_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 'ins', 's', 'strike', 'del', 'a', 'code', 'pre', 'tg-spoiler', 'blockquote'])

/** Telegram rejects unknown or unbalanced tags with "can't parse entities". */
export function checkTelegramHtml(input: string): string | undefined {
  const stack: string[] = []
  const tagRe = /<\/?([a-zA-Z-]+)[^>]*>/g
  for (const match of input.matchAll(tagRe)) {
    const [whole, rawName = ''] = match
    const name = rawName.toLowerCase()
    if (!HTML_TAGS.has(name)) return `Unsupported start tag "${name}" at byte offset ${match.index}`
    if (whole.startsWith('</')) {
      if (stack.pop() !== name) return `Can't find end tag corresponding to start tag "${name}"`
    } else {
      stack.push(name)
    }
  }
  if (stack.length) return `Can't find end tag corresponding to start tag "${stack.at(-1)}"`
  if (/&(?!(lt|gt|amp|quot|#\d+);)/.test(input)) return 'Unsupported HTML entity: "&" must be escaped as &amp;'
  return undefined
}

function telegramError(code: number, description: string) {
  return json(code, { ok: false, error_code: code, description })
}

export function createTelegramService(token: string, allowedChatIds: string[]): MockService & {
  messages: TelegramMessage[]
} {
  const messages: TelegramMessage[] = []
  let nextId = 501

  const router = new Router()

  function checkToken(raw: string | undefined) {
    return raw === token ? undefined : telegramError(401, 'Unauthorized')
  }

  router.on('GET', '/:bot/getMe', (req) => checkToken(req.params.bot?.slice(3)) ?? getMe())
  router.post('/:bot/getMe', (req) => checkToken(req.params.bot?.slice(3)) ?? getMe())

  function getMe() {
    return json(200, {
      ok: true,
      result: { id: Number(token.split(':')[0]), is_bot: true, first_name: 'Demo Ops Bot', username: 'demo_ops_bot' },
    })
  }

  router.post('/:bot/sendMessage', (req) => {
    const denied = checkToken(req.params.bot?.slice(3))
    if (denied) return denied
    const body = asRecord(req.body)
    const chatId = String(body.chat_id ?? '')
    const content = typeof body.text === 'string' ? body.text : ''
    if (!chatId) return telegramError(400, 'Bad Request: chat_id is empty')
    if (!allowedChatIds.includes(chatId)) return telegramError(400, 'Bad Request: chat not found')
    if (!content.trim()) return telegramError(400, 'Bad Request: message text is empty')
    if (content.length > 4096) return telegramError(400, 'Bad Request: message is too long')
    const parseMode = typeof body.parse_mode === 'string' ? body.parse_mode : undefined
    if (parseMode?.toUpperCase() === 'HTML') {
      const problem = checkTelegramHtml(content)
      if (problem) return telegramError(400, `Bad Request: can't parse entities: ${problem}`)
    }
    const message: TelegramMessage = {
      message_id: nextId++,
      chat_id: chatId,
      text: content,
      parse_mode: parseMode,
      reply_markup: body.reply_markup,
      date: Math.floor(now().getTime() / 1000),
    }
    messages.push(message)
    return json(200, {
      ok: true,
      result: {
        message_id: message.message_id,
        date: message.date,
        chat: { id: Number(chatId), type: chatId.startsWith('-') ? 'supergroup' : 'private', title: 'Demo Ops' },
        text: content,
      },
    })
  })

  return {
    name: 'telegram',
    prefix: '/telegram',
    router,
    messages,
    reset: () => {
      messages.length = 0
      nextId = 501
    },
    snapshot: () => ({ messages }),
  }
}
