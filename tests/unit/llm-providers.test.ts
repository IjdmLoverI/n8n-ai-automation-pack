import { describe, expect, it, vi } from 'vitest'
import { createAnthropicProvider } from '../../src/llm/anthropic.ts'
import { LlmRefusalError, parseJsonAnswer, providerFromEnv } from '../../src/llm/index.ts'
import { createOpenAiProvider } from '../../src/llm/openai.ts'

/** A fetch stand-in that records the request and returns a canned JSON response. */
function fakeFetch(responseBody: unknown, status = 200) {
  const calls: { url: string; headers: Headers; body: Record<string, unknown> }[] = []
  const impl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    calls.push({ url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? '{}')) })
    return new Response(JSON.stringify(responseBody), { status, headers: { 'content-type': 'application/json', 'request-id': 'req_test' } })
  })
  return { impl: impl as unknown as typeof fetch, calls }
}

const anthropicMessage = (text: string, extra: Record<string, unknown> = {}) => ({
  id: 'msg_test',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5-5',
  content: [{ type: 'text', text }],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage: { input_tokens: 12, output_tokens: 7 },
  ...extra,
})

describe('Anthropic provider', () => {
  it('sends system, prompt, effort and the server-side fallback opt-in, and returns the text', async () => {
    const { impl, calls } = fakeFetch(anthropicMessage('{"ok":true}'))
    const provider = createAnthropicProvider({ apiKey: 'test-key', baseURL: 'https://llm.example.test', fetch: impl, maxRetries: 0 })
    const result = await provider.complete({ system: 'Task: x', prompt: 'hello', maxTokens: 256, effort: 'low' })

    expect(result).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5-5', text: '{"ok":true}', inputTokens: 12, outputTokens: 7 })
    const [call] = calls
    expect(call?.url).toBe('https://llm.example.test/v1/messages')
    expect(call?.body).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 256,
      system: 'Task: x',
      messages: [{ role: 'user', content: 'hello' }],
      output_config: { effort: 'low' },
      fallbacks: 'default',
    })
    expect(call?.headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01')
  })

  it('does not ask for fallbacks on Haiku, which has none', async () => {
    const { impl, calls } = fakeFetch(anthropicMessage('hi', { model: 'claude-haiku-5-5' }))
    const provider = createAnthropicProvider({ apiKey: 'k', model: 'claude-haiku-5-5', baseURL: 'https://llm.example.test', fetch: impl, maxRetries: 0 })
    await provider.complete({ system: 's', prompt: 'p', maxTokens: 64 })
    expect(calls[0]?.body.fallbacks).toBeUndefined()
    expect(calls[0]?.headers.get('anthropic-beta')).toBeNull()
  })

  it('turns a refusal into a typed error instead of returning empty text', async () => {
    const { impl } = fakeFetch(anthropicMessage('', { content: [], stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber', explanation: null } }))
    const provider = createAnthropicProvider({ apiKey: 'k', baseURL: 'https://llm.example.test', fetch: impl, maxRetries: 0 })
    const error = await provider.complete({ system: 's', prompt: 'p', maxTokens: 64 }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(LlmRefusalError)
    expect((error as LlmRefusalError).category).toBe('cyber')
  })
})

describe('OpenAI provider', () => {
  it('maps the request to chat completions and reads the first choice', async () => {
    const { impl, calls } = fakeFetch({
      id: 'chatcmpl-test',
      object: 'chat.completion',
      created: 1,
      model: 'gpt-5-mini',
      choices: [{ index: 0, message: { role: 'assistant', content: '{"a":1}', refusal: null }, finish_reason: 'stop', logprobs: null }],
      usage: { prompt_tokens: 9, completion_tokens: 3, total_tokens: 12 },
    })
    const provider = createOpenAiProvider({ apiKey: 'k', baseURL: 'https://oai.example.test/v1', fetch: impl, maxRetries: 0 })
    const result = await provider.complete({ system: 'sys', prompt: 'user', maxTokens: 100 })
    expect(result).toMatchObject({ provider: 'openai', text: '{"a":1}', inputTokens: 9, outputTokens: 3 })
    expect(calls[0]?.url).toBe('https://oai.example.test/v1/chat/completions')
    expect(calls[0]?.body).toMatchObject({
      model: 'gpt-5-mini',
      max_completion_tokens: 100,
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'user' },
      ],
    })
  })
})

describe('provider selection', () => {
  it('defaults to demo mode against the mock LLM when no key is set', () => {
    const provider = providerFromEnv({})
    expect(provider).toMatchObject({ name: 'anthropic', demo: true, model: 'claude-opus-5-5' })
  })

  it('prefers Anthropic, then OpenAI, and honours LLM_MODEL', () => {
    expect(providerFromEnv({ ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o', LLM_MODEL: 'claude-haiku-5-5' })).toMatchObject({
      name: 'anthropic',
      demo: false,
      model: 'claude-haiku-5-5',
    })
    expect(providerFromEnv({ OPENAI_API_KEY: 'o' })).toMatchObject({ name: 'openai', model: 'gpt-5-mini' })
  })

  it('treats an empty LLM_PROVIDER, as copied from .env.example, as not set', () => {
    const copied = { LLM_PROVIDER: '', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', ANTHROPIC_BASE_URL: '', OPENAI_BASE_URL: '' }
    expect(providerFromEnv(copied)).toMatchObject({ name: 'anthropic', demo: true })
    expect(providerFromEnv({ ...copied, ANTHROPIC_API_KEY: 'a' })).toMatchObject({ name: 'anthropic', demo: false })
    expect(providerFromEnv({ ...copied, LLM_PROVIDER: ' OpenAI ', OPENAI_API_KEY: 'o' })).toMatchObject({ name: 'openai' })
  })

  it('fails clearly when a provider is forced without its key', () => {
    expect(() => providerFromEnv({ LLM_PROVIDER: 'anthropic' })).toThrow('ANTHROPIC_API_KEY')
    expect(() => providerFromEnv({ LLM_PROVIDER: 'other' })).toThrow('Unknown LLM_PROVIDER')
  })
})

describe('parseJsonAnswer', () => {
  it('accepts bare JSON and fenced JSON', () => {
    expect(parseJsonAnswer('{"a":1}')).toEqual({ a: 1 })
    expect(parseJsonAnswer('Here you go:\n```json\n{"a":2}\n```')).toEqual({ a: 2 })
    expect(() => parseJsonAnswer('no json')).toThrow(SyntaxError)
  })
})
