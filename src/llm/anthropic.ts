import Anthropic from '@anthropic-ai/sdk'
import { LlmRefusalError, type CompletionRequest, type CompletionResult, type LlmProvider } from './types.ts'

export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-5'

export interface AnthropicProviderOptions {
  apiKey: string
  model?: string
  baseURL?: string
  demo?: boolean
  maxRetries?: number
  fetch?: typeof fetch
}

/** Haiku has no server-side fallback, so only the larger models get the `fallbacks` opt-in. */
function supportsFallbacks(model: string): boolean {
  return /^claude-(opus|sonnet|fable)-5/.test(model)
}

export function createAnthropicProvider(options: AnthropicProviderOptions): LlmProvider {
  const model = options.model ?? DEFAULT_CLAUDE_MODEL
  const client = new Anthropic({
    apiKey: options.apiKey,
    baseURL: options.baseURL,
    maxRetries: options.maxRetries ?? 2,
    fetch: options.fetch,
  })

  return {
    name: 'anthropic',
    model,
    demo: options.demo ?? false,
    async complete(request: CompletionRequest): Promise<CompletionResult> {
      const params = {
        model,
        max_tokens: request.maxTokens,
        system: request.system,
        messages: [{ role: 'user' as const, content: request.prompt }],
        output_config: { effort: request.effort ?? 'medium' },
      }
      const response = supportsFallbacks(model)
        ? await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
        : await client.beta.messages.create(params)

      if (response.stop_reason === 'refusal') {
        throw new LlmRefusalError(`${response.model} declined the request`, response.stop_details?.category ?? null)
      }
      const text = response.content
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('')
      return {
        provider: 'anthropic',
        model: response.model,
        text,
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
      }
    },
  }
}
