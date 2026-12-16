import { randomUUID } from 'node:crypto'
import { asRecord, bearerToken, json, Router, type MockRequest, type MockResponse } from '../http.ts'
import { think } from '../llm/brain.ts'
import { now, type MockService } from '../service.ts'

/**
 * One endpoint, two wire formats: Anthropic Messages (POST /v1/messages) and OpenAI Chat Completions
 * (POST /v1/chat/completions), both with optional SSE streaming, tool calls and JSON output modes.
 */

export interface LlmCall {
  at: string
  api: 'anthropic' | 'openai'
  model: string
  task: string
  stream: boolean
  mode: 'text' | 'tool' | 'json_schema'
}

const MODELS = [
  { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5 (demo mock)', owned_by: 'anthropic' },
  { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5 (demo mock)', owned_by: 'anthropic' },
  { id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5 (demo mock)', owned_by: 'anthropic' },
  { id: 'gpt-5-mini', display_name: 'GPT-5 mini (demo mock)', owned_by: 'openai' },
  { id: 'gpt-5', display_name: 'GPT-5 (demo mock)', owned_by: 'openai' },
]

/** Models that reject sampling parameters and disabled thinking, as the real API does. */
const NO_SAMPLING = /^claude-(opus-5|sonnet-5|haiku-5|fable)/

const tokens = (text: string) => Math.max(1, Math.ceil(text.length / 4))

function blockText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => {
      const p = asRecord(part)
      if (typeof p.text === 'string') return p.text
      if (p.type === 'tool_result') return blockText(p.content)
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

function sse(event: string | undefined, data: unknown): string {
  return `${event ? `event: ${event}\n` : ''}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`
}

function chunks(text: string, size = 24): string[] {
  const out: string[] = []
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size))
  return out.length ? out : ['']
}

function anthropicError(status: number, type: string, message: string) {
  return json(status, { type: 'error', error: { type, message }, request_id: 'req_demo' })
}

function openaiError(status: number, type: string, message: string, param: string | null = null) {
  return json(status, { error: { message, type, param, code: null } })
}

/** The single tool a structured-output request asks for, if any. */
function pickTool(tools: unknown, toolChoice: unknown): { name: string } | undefined {
  if (!Array.isArray(tools) || tools.length === 0) return undefined
  const choice = asRecord(toolChoice)
  const forced = typeof choice.name === 'string' ? choice.name : asRecord(choice.function).name
  const names = tools.map((t) => {
    const tool = asRecord(t)
    return String(tool.name ?? asRecord(tool.function).name ?? '')
  })
  if (typeof forced === 'string' && names.includes(forced)) return { name: forced }
  return names.length === 1 && names[0] ? { name: names[0] } : undefined
}

export function createLlmService(keys: { anthropic: string; openai: string }): MockService & { calls: LlmCall[] } {
  const calls: LlmCall[] = []
  const router = new Router()

  function anthropicMessages(req: MockRequest): MockResponse {
    const body = asRecord(req.body)
    const model = typeof body.model === 'string' ? body.model : ''
    const messages = Array.isArray(body.messages) ? body.messages : []
    if (!model) return anthropicError(400, 'invalid_request_error', 'model: Field required')
    if (typeof body.max_tokens !== 'number') return anthropicError(400, 'invalid_request_error', 'max_tokens: Field required')
    if (messages.length === 0) return anthropicError(400, 'invalid_request_error', 'messages: at least one message is required')
    if (NO_SAMPLING.test(model)) {
      for (const param of ['temperature', 'top_p', 'top_k']) {
        if (body[param] !== undefined) {
          return anthropicError(400, 'invalid_request_error', `${param}: sampling parameters are not supported for ${model}`)
        }
      }
      const thinking = asRecord(body.thinking)
      if (thinking.type === 'disabled' || thinking.budget_tokens !== undefined) {
        return anthropicError(400, 'invalid_request_error', `thinking: only adaptive thinking is supported for ${model}`)
      }
    }

    const system = blockText(body.system)
    const conversation = messages.map((m) => blockText(asRecord(m).content)).join('\n')
    const answer = think(system, conversation)
    const tool = pickTool(body.tools, body.tool_choice)
    const outputFormat = asRecord(asRecord(body.output_config).format)
    const mode: LlmCall['mode'] = tool && typeof answer.value === 'object' ? 'tool' : outputFormat.type === 'json_schema' ? 'json_schema' : 'text'
    const textOut = typeof answer.value === 'string' ? answer.value : JSON.stringify(answer.value)
    const stream = body.stream === true
    calls.push({ at: now().toISOString(), api: 'anthropic', model, task: answer.task, stream, mode })

    const id = `msg_demo_${randomUUID().replace(/-/g, '').slice(0, 20)}`
    const inputTokens = tokens(system + conversation)
    const block =
      mode === 'tool' && tool
        ? { type: 'tool_use', id: `toolu_demo_${randomUUID().slice(0, 8)}`, name: tool.name, input: answer.value }
        : { type: 'text', text: textOut }
    const stopReason = mode === 'tool' ? 'tool_use' : 'end_turn'
    const outputTokens = tokens(textOut)

    if (!stream) {
      return json(200, {
        id,
        type: 'message',
        role: 'assistant',
        model,
        content: [block],
        stop_reason: stopReason,
        stop_sequence: null,
        stop_details: null,
        usage: { input_tokens: inputTokens, output_tokens: outputTokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      })
    }

    const events = [
      sse('message_start', {
        type: 'message_start',
        message: {
          id,
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: inputTokens, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        },
      }),
    ]
    if (block.type === 'tool_use') {
      events.push(sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { ...block, input: {} } }))
      for (const piece of chunks(textOut)) {
        events.push(sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: piece } }))
      }
    } else {
      events.push(sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }))
      events.push(sse('ping', { type: 'ping' }))
      for (const piece of chunks(textOut)) {
        events.push(sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } }))
      }
    }
    events.push(
      sse('content_block_stop', { type: 'content_block_stop', index: 0 }),
      sse('message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: outputTokens } }),
      sse('message_stop', { type: 'message_stop' }),
    )
    return { status: 200, events }
  }

  function openaiChat(req: MockRequest): MockResponse {
    const body = asRecord(req.body)
    const model = typeof body.model === 'string' ? body.model : ''
    const messages = Array.isArray(body.messages) ? body.messages : []
    if (!model) return openaiError(400, 'invalid_request_error', 'you must provide a model parameter', 'model')
    if (messages.length === 0) return openaiError(400, 'invalid_request_error', "'messages' must contain at least one message", 'messages')

    const system = messages
      .filter((m) => ['system', 'developer'].includes(String(asRecord(m).role)))
      .map((m) => blockText(asRecord(m).content))
      .join('\n')
    const conversation = messages
      .filter((m) => !['system', 'developer'].includes(String(asRecord(m).role)))
      .map((m) => blockText(asRecord(m).content))
      .join('\n')
    const answer = think(system, conversation)
    const tool = pickTool(body.tools, body.tool_choice)
    const responseFormat = asRecord(body.response_format).type
    const mode: LlmCall['mode'] = tool && typeof answer.value === 'object' ? 'tool' : responseFormat === 'json_schema' ? 'json_schema' : 'text'
    const textOut = typeof answer.value === 'string' ? answer.value : JSON.stringify(answer.value)
    const stream = body.stream === true
    calls.push({ at: now().toISOString(), api: 'openai', model, task: answer.task, stream, mode })

    const id = `chatcmpl-demo${randomUUID().replace(/-/g, '').slice(0, 16)}`
    const created = Math.floor(now().getTime() / 1000)
    const usage = { prompt_tokens: tokens(system + conversation), completion_tokens: tokens(textOut), total_tokens: 0 }
    usage.total_tokens = usage.prompt_tokens + usage.completion_tokens
    const toolCall =
      mode === 'tool' && tool
        ? { id: `call_demo_${randomUUID().slice(0, 8)}`, type: 'function', function: { name: tool.name, arguments: textOut } }
        : undefined
    const finish = toolCall ? 'tool_calls' : 'stop'

    if (!stream) {
      return json(200, {
        id,
        object: 'chat.completion',
        created,
        model,
        choices: [
          {
            index: 0,
            message: toolCall
              ? { role: 'assistant', content: null, tool_calls: [toolCall], refusal: null }
              : { role: 'assistant', content: textOut, refusal: null },
            logprobs: null,
            finish_reason: finish,
          },
        ],
        usage,
        system_fingerprint: 'fp_demo',
      })
    }

    const frame = (delta: unknown, finishReason: string | null) =>
      sse(undefined, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta, logprobs: null, finish_reason: finishReason }] })
    const events = [frame({ role: 'assistant', content: toolCall ? null : '' }, null)]
    if (toolCall) {
      events.push(frame({ tool_calls: [{ index: 0, ...toolCall, function: { name: tool?.name, arguments: '' } }] }, null))
      for (const piece of chunks(textOut)) events.push(frame({ tool_calls: [{ index: 0, function: { arguments: piece } }] }, null))
    } else {
      for (const piece of chunks(textOut)) events.push(frame({ content: piece }, null))
    }
    events.push(frame({}, finish))
    if (asRecord(body.stream_options).include_usage) {
      events.push(sse(undefined, { id, object: 'chat.completion.chunk', created, model, choices: [], usage }))
    }
    events.push(sse(undefined, '[DONE]'))
    return { status: 200, events }
  }

  router.post('/v1/messages', anthropicMessages)
  router.post('/v1/chat/completions', openaiChat)

  router.get('/v1/models', (req) => {
    if (req.headers['anthropic-version']) {
      const data = MODELS.filter((m) => m.owned_by === 'anthropic').map((m) => ({
        type: 'model',
        id: m.id,
        display_name: m.display_name,
        created_at: '2026-01-01T00:00:00Z',
      }))
      return json(200, { data, has_more: false, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null })
    }
    return json(200, {
      object: 'list',
      data: MODELS.map((m) => ({ id: m.id, object: 'model', created: 1767225600, owned_by: m.owned_by })),
    })
  })

  return {
    name: 'llm',
    prefix: '/llm',
    router,
    calls,
    authorize: (req) => {
      const supplied = (req.headers['x-api-key'] as string | undefined) ?? bearerToken(req.headers)
      if (supplied === keys.anthropic || supplied === keys.openai) return undefined
      return req.headers['anthropic-version']
        ? anthropicError(401, 'authentication_error', 'invalid x-api-key')
        : openaiError(401, 'invalid_request_error', 'Incorrect API key provided.')
    },
    reset: () => {
      calls.length = 0
    },
    snapshot: () => ({ calls }),
  }
}
