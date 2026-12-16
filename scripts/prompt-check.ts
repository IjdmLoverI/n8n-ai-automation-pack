// npm run prompt-check: sends every prompt of the pack to the configured LLM and checks the answers
// against the same schemas the workflows' Structured Output Parsers use.
// Demo mode (no keys) starts the mock LLM in-process; with ANTHROPIC_API_KEY or OPENAI_API_KEY it calls
// the real API, so run it once before switching a client's workflows to real credentials.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from '../src/harness/paths.ts'
import { parseJsonAnswer, providerFromEnv } from '../src/llm/index.ts'
import { startMockServer } from '../src/mocks/server.ts'
import { PROMPT_CHECK_INPUTS } from '../src/samples/prompt-inputs.ts'
import { PROMPTS, renderUser, type PromptName } from '../src/prompts/index.ts'
import { loadDemoConfig } from '../src/shared/demo-config.ts'

const envFile = join(ROOT, '.env')
if (existsSync(envFile)) process.loadEnvFile(envFile)

let provider = providerFromEnv()
const mocks = provider.demo ? await startMockServer({ port: 0, config: loadDemoConfig() }) : undefined
if (mocks) provider = providerFromEnv({ ...process.env, LLM_PROVIDER: 'demo', MOCK_BASE_URL: mocks.url })

console.log(`prompt-check: ${provider.name} ${provider.model}${provider.demo ? ' (demo mock)' : ''}\n`)

let failures = 0
for (const name of Object.keys(PROMPTS) as PromptName[]) {
  const spec = PROMPTS[name]
  for (const [label, inputs] of Object.entries(PROMPT_CHECK_INPUTS[name])) {
    const started = Date.now()
    try {
      const result = await provider.complete({
        system: spec.system,
        prompt: renderUser(spec.user, inputs),
        maxTokens: spec.maxTokens,
        effort: spec.effort,
      })
      const parsed = spec.schema.safeParse(parseJsonAnswer(result.text))
      if (!parsed.success) throw new Error(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '))
      console.log(`ok    ${spec.task} / ${label}  (${Date.now() - started} ms, ${result.inputTokens}+${result.outputTokens} tokens)`)
    } catch (error) {
      failures += 1
      console.log(`FAIL  ${spec.task} / ${label}: ${(error as Error).message}`)
    }
  }
}

await mocks?.close()
console.log(failures ? `\n${failures} prompt check(s) failed` : '\nall prompts return schema-valid answers')
process.exitCode = failures ? 1 : 0
