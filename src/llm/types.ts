export type ProviderName = 'anthropic' | 'openai'

export interface CompletionRequest {
  system: string
  prompt: string
  maxTokens: number
  /** Reasoning effort for Claude models; ignored by the OpenAI provider. */
  effort?: 'low' | 'medium' | 'high'
}

export interface CompletionResult {
  provider: ProviderName
  model: string
  text: string
  inputTokens: number
  outputTokens: number
}

export interface LlmProvider {
  readonly name: ProviderName
  readonly model: string
  /** True when the provider points at the local mock instead of a real API. */
  readonly demo: boolean
  complete(request: CompletionRequest): Promise<CompletionResult>
}

export class LlmRefusalError extends Error {
  readonly category: string | null

  constructor(message: string, category: string | null) {
    super(message)
    this.name = 'LlmRefusalError'
    this.category = category
  }
}

/** Accepts bare JSON or JSON wrapped in a Markdown code fence, as models sometimes return it. */
export function parseJsonAnswer(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)?.[1]
  const candidate = (fenced ?? text).trim()
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start === -1 || end < start) throw new SyntaxError('No JSON object in the model answer')
  return JSON.parse(candidate.slice(start, end + 1))
}
