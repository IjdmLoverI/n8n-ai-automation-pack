import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createWriteStream, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { assertN8nInstalled, N8N_BIN, ROOT } from './paths.ts'

export interface CliResult {
  code: number
  output: string
}

/** Runs one n8n CLI command (import, export, ...) and returns its exit code and combined output. */
export function runN8nCli(args: string[], env: NodeJS.ProcessEnv): Promise<CliResult> {
  assertN8nInstalled()
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [N8N_BIN, ...args], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? 1, output }))
  })
}

export async function runN8nCliOrThrow(args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  const result = await runN8nCli(args, env)
  if (result.code !== 0) throw new Error(`n8n ${args.join(' ')} failed with exit code ${result.code}:\n${result.output}`)
  return result.output
}

export interface RunningN8n {
  child: ChildProcess
  logFile: string
  stop: () => Promise<void>
}

/** Kills the process and its children (n8n starts a task-runner process next to the main one). */
export function killTree(pid: number): void {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    try {
      process.kill(-pid, 'SIGTERM')
    } catch {
      process.kill(pid, 'SIGTERM')
    }
  }
}

export async function waitForUrl(url: string, timeoutMs: number, isAlive: () => boolean = () => true): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastError = ''
  while (Date.now() < deadline) {
    if (!isAlive()) throw new Error(`Process exited before ${url} became ready`)
    try {
      const res = await fetch(url)
      if (res.ok) return
      lastError = `HTTP ${res.status}`
    } catch (error) {
      lastError = (error as Error).message
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error(`Timed out waiting for ${url} (${lastError})`)
}

export async function startN8n(options: {
  env: NodeJS.ProcessEnv
  url: string
  logDir: string
  echo?: boolean
}): Promise<RunningN8n> {
  assertN8nInstalled()
  mkdirSync(options.logDir, { recursive: true })
  const logFile = join(options.logDir, 'n8n.log')
  const log = createWriteStream(logFile, { flags: 'w' })
  const child = spawn(process.execPath, [N8N_BIN, 'start'], {
    cwd: ROOT,
    env: options.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  })
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', (chunk: Buffer) => {
      log.write(chunk)
      if (options.echo) process.stdout.write(`[n8n] ${chunk.toString()}`)
    })
  }
  let exited = false
  child.on('exit', (code, signal) => {
    exited = true
    log.write(`\n[harness] n8n exited (code ${code}, signal ${signal})\n`)
  })

  const stop = async () => {
    if (!exited && child.pid) killTree(child.pid)
    await new Promise<void>((resolve) => {
      if (exited) resolve()
      else child.once('exit', () => resolve())
      setTimeout(resolve, 10_000)
    })
    log.end()
  }

  try {
    // On machines where an antivirus scans every file n8n loads, the first start can take several minutes.
    await waitForUrl(`${options.url}/healthz/readiness`, Number(process.env.N8N_START_TIMEOUT_MS ?? 900_000), () => !exited)
  } catch (error) {
    await stop()
    throw new Error(`${(error as Error).message}. See ${logFile}`)
  }
  return { child, logFile, stop }
}
