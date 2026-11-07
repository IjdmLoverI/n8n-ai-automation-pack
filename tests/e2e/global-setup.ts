import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TestProject } from 'vitest/node'
import { runtimeDir } from '../../src/harness/paths.ts'
import { startStack, type Stack } from '../../src/harness/stack.ts'

declare module 'vitest' {
  export interface ProvidedContext {
    n8nUrl: string
    mockUrl: string
    apiKey: string
  }
}

let stack: Stack | undefined
let startedAt = ''

export async function setup(project: TestProject): Promise<void> {
  // E2E_ATTACH=1 reuses a stack that is already running (see .runtime/test/stack.json), for quick reruns.
  if (process.env.E2E_ATTACH === '1') {
    const running = JSON.parse(readFileSync(join(runtimeDir('test'), 'stack.json'), 'utf8')) as Record<'n8nUrl' | 'mockUrl' | 'apiKey', string>
    project.provide('n8nUrl', running.n8nUrl)
    project.provide('mockUrl', running.mockUrl)
    project.provide('apiKey', running.apiKey)
    return
  }
  stack = await startStack('test', { log: (line) => console.log(`[e2e] ${line}`) })
  startedAt = new Date(Date.now() - 2000).toISOString()
  project.provide('n8nUrl', stack.settings.n8nUrl)
  project.provide('mockUrl', stack.mocks.url)
  project.provide('apiKey', stack.apiKey)
}

interface ExecutionDetail {
  id: string
  workflowId: string
  status: string
  mode: string
  startedAt: string
  data?: { resultData?: { error?: { message?: string; description?: string }; lastNodeExecuted?: string } }
}

/** Saves the errors of failed runs next to the n8n log, so a red test can be read without n8n running. */
async function saveFailedRuns(current: Stack): Promise<void> {
  try {
    const failed = (await current.api.executions({ status: 'error', limit: 100 })).filter((run) => run.startedAt >= startedAt)
    const details = await Promise.all(failed.map((run) => current.api.execution(run.id, true) as Promise<ExecutionDetail>))
    const summary = details.map((run) => ({
      id: run.id,
      workflowId: run.workflowId,
      mode: run.mode,
      startedAt: run.startedAt,
      node: run.data?.resultData?.lastNodeExecuted,
      error: run.data?.resultData?.error?.message,
      description: run.data?.resultData?.error?.description,
    }))
    writeFileSync(join(runtimeDir('test'), 'failed-executions.json'), JSON.stringify(summary, null, 2))
  } catch (error) {
    console.warn(`[e2e] could not save failed executions: ${(error as Error).message}`)
  }
}

export async function teardown(): Promise<void> {
  if (!stack) return
  await saveFailedRuns(stack)
  await stack.stop()
}
