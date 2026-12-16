import Anthropic from '@anthropic-ai/sdk'
import OpenAI from 'openai'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startMockServer, type MockServer } from '../../src/mocks/server.ts'
import { PROMPTS, renderUser } from '../../src/prompts/index.ts'
import { SAMPLE_PAYLOADS } from '../../src/samples/payloads.ts'
import { loadDemoConfig } from '../../src/shared/demo-config.ts'

// The official SDKs talk to the mock LLM exactly as they would to the real APIs.
const config = loadDemoConfig({})
let mocks: MockServer
let anthropic: Anthropic
let openai: OpenAI

const lead = PROMPTS.leadQualification
const leadPrompt = renderUser(lead.user, { lead: SAMPLE_PAYLOADS.leadHot })

beforeAll(async () => {
  mocks = await startMockServer({ port: 0, config })
  anthropic = new Anthropic({ apiKey: config.tokens.anthropic, baseURL: `${mocks.url}/llm`, maxRetries: 0 })
  openai = new OpenAI({ apiKey: config.tokens.openai, baseURL: `${mocks.url}/llm/v1`, maxRetries: 0 })
})

afterAll(async () => {
  await mocks.close()
})

describe('mock LLM with the Anthropic SDK', () => {
  it('answers messages.create with a schema-valid JSON text block', async () => {
    const message = await anthropic.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 1024,
      system: lead.system,
      messages: [{ role: 'user', content: leadPrompt }],
    })
    expect(message.stop_reason).toBe('end_turn')
    const block = message.content[0]
    expect(block?.type).toBe('text')
    const answer = JSON.parse(block?.type === 'text' ? block.text : '{}')
    expect(lead.schema.parse(answer).intent).toBe('purchase')
  })

  it('streams the same answer as server-sent events', async () => {
    const stream = anthropic.messages.stream({
      model: 'claude-opus-5-5',
      max_tokens: 1024,
      system: lead.system,
      messages: [{ role: 'user', content: leadPrompt }],
    })
    const final = await stream.finalMessage()
    const block = final.content[0]
    expect(block?.type === 'text' && JSON.parse(block.text).score).toBeGreaterThanOrEqual(70)
    expect(final.usage.output_tokens).toBeGreaterThan(0)
  })

  it('rejects sampling parameters for current Claude models, like the real API', async () => {
    // SDK 1.x no longer types temperature; older clients (and n8n's LangChain nodes) can still send it.
    const res = await fetch(`${mocks.url}/llm/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': config.tokens.anthropic, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 16, temperature: 0.2, messages: [{ role: 'user', content: 'ping' }] }),
    })
    expect(res.status).toBe(400)
    expect((await res.json()).error.type).toBe('invalid_request_error')
  })

  it('rejects a wrong key', async () => {
    const wrong = new Anthropic({ apiKey: 'nope', baseURL: `${mocks.url}/llm`, maxRetries: 0 })
    const error = await wrong.messages.create({ model: 'claude-opus-5-5', max_tokens: 16, messages: [{ role: 'user', content: 'ping' }] }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Anthropic.AuthenticationError)
  })

  it('lists models', async () => {
    const page = await anthropic.models.list()
    expect(page.data.map((m) => m.id)).toContain('claude-opus-5-5')
  })
})

describe('mock LLM with the OpenAI SDK', () => {
  it('answers chat completions', async () => {
    const completion = await openai.chat.completions.create({
      model: 'gpt-5-mini',
      messages: [
        { role: 'system', content: PROMPTS.supportTriage.system },
        { role: 'user', content: renderUser(PROMPTS.supportTriage.user, { ticket: SAMPLE_PAYLOADS.ticketShippingEs }) },
      ],
    })
    const triage = PROMPTS.supportTriage.schema.parse(JSON.parse(completion.choices[0]?.message.content ?? '{}'))
    expect(triage).toMatchObject({ category: 'shipping', language: 'es' })
  })

  it('streams chunks and ends with [DONE]', async () => {
    const stream = await openai.chat.completions.create({
      model: 'gpt-5-mini',
      stream: true,
      messages: [
        { role: 'system', content: PROMPTS.adsSummary.system },
        { role: 'user', content: 'ping' },
      ],
    })
    let text = ''
    for await (const chunk of stream) text += chunk.choices[0]?.delta.content ?? ''
    expect(text.length).toBeGreaterThan(0)
  })

  it('returns tool calls when a single function is forced', async () => {
    const completion = await openai.chat.completions.create({
      model: 'gpt-5-mini',
      messages: [
        { role: 'system', content: lead.system },
        { role: 'user', content: leadPrompt },
      ],
      tools: [{ type: 'function', function: { name: 'record_lead', parameters: { type: 'object' } } }],
      tool_choice: { type: 'function', function: { name: 'record_lead' } },
    })
    const call = completion.choices[0]?.message.tool_calls?.[0]
    expect(call?.type === 'function' && JSON.parse(call.function.arguments).intent).toBe('purchase')
  })
})
