import { loadDemoConfig } from '../shared/demo-config.ts'
import { createAnthropicProvider, DEFAULT_CLAUDE_MODEL } from './anthropic.ts'
import { createOpenAiProvider, DEFAULT_OPENAI_MODEL } from './openai.ts'
import type { LlmProvider } from './types.ts'

export * from './types.ts'

/**
 * LLM_PROVIDER=anthropic|openai|demo picks the provider. Without it: Anthropic when ANTHROPIC_API_KEY
 * is set, then OpenAI when OPENAI_API_KEY is set, otherwise demo mode against the local mock LLM
 * (still through the official Anthropic SDK, only the base URL and key differ).
 */
export function providerFromEnv(env: NodeJS.ProcessEnv = process.env, fetchImpl?: typeof fetch): LlmProvider {
  // An empty value (LLM_PROVIDER= as in .env.example) means "not set".
  const requested = env.LLM_PROVIDER?.trim().toLowerCase() || undefined
  const choice = requested ?? (env.ANTHROPIC_API_KEY ? 'anthropic' : env.OPENAI_API_KEY ? 'openai' : 'demo')

  switch (choice) {
    case 'anthropic': {
      if (!env.ANTHROPIC_API_KEY) throw new Error('LLM_PROVIDER=anthropic needs ANTHROPIC_API_KEY')
      return createAnthropicProvider({
        apiKey: env.ANTHROPIC_API_KEY,
        baseURL: env.ANTHROPIC_BASE_URL || undefined,
        model: env.LLM_MODEL || DEFAULT_CLAUDE_MODEL,
        fetch: fetchImpl,
      })
    }
    case 'openai': {
      if (!env.OPENAI_API_KEY) throw new Error('LLM_PROVIDER=openai needs OPENAI_API_KEY')
      return createOpenAiProvider({
        apiKey: env.OPENAI_API_KEY,
        baseURL: env.OPENAI_BASE_URL || undefined,
        model: env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL,
        fetch: fetchImpl,
      })
    }
    case 'demo': {
      const demo = loadDemoConfig(env)
      return createAnthropicProvider({
        apiKey: demo.tokens.anthropic,
        baseURL: `${demo.mockBaseUrl}/llm`,
        model: env.LLM_MODEL || DEFAULT_CLAUDE_MODEL,
        demo: true,
        maxRetries: 0,
        fetch: fetchImpl,
      })
    }
    default:
      throw new Error(`Unknown LLM_PROVIDER "${requested}" (use anthropic, openai or demo)`)
  }
}
