import OpenAI from 'openai'
import type { CompletionRequest, CompletionResult, LlmProvider } from './types.ts'

export const DEFAULT_OPENAI_MODEL = 'gpt-5-mini'

export interface OpenAiProviderOptions {
  apiKey: string
  model?: string
  baseURL?: string
  demo?: boolean
  maxRetries?: number
  fetch?: typeof fetch
}

export function createOpenAiProvider(options: OpenAiProviderOptions): LlmProvider {
  const model = options.model ?? DEFAULT_OPENAI_MODEL
  const client = new OpenAI({
    apiKey: options.apiKey,
    baseURL: options.baseURL,
    maxRetries: options.maxRetries ?? 2,
    fetch: options.fetch,
  })

  return {
    name: 'openai',
    model,
    demo: options.demo ?? false,
    async complete(request: CompletionRequest): Promise<CompletionResult> {
      const completion = await client.chat.completions.create({
        model,
        max_completion_tokens: request.maxTokens,
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.prompt },
        ],
      })
      const choice = completion.choices[0]
      if (choice?.message.refusal) throw new Error(`${model} refused: ${choice.message.refusal}`)
      return {
        provider: 'openai',
        model: completion.model,
        text: choice?.message.content ?? '',
        inputTokens: completion.usage?.prompt_tokens ?? 0,
        outputTokens: completion.usage?.completion_tokens ?? 0,
      }
    },
  }
}
