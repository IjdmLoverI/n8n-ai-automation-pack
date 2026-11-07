import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const WORKFLOWS_DIR = join(ROOT, 'workflows')
export const N8N_PACKAGE_DIR = join(ROOT, 'tools', 'n8n')
export const N8N_BIN = join(N8N_PACKAGE_DIR, 'node_modules', 'n8n', 'bin', 'n8n')

export type StackMode = 'demo' | 'test'

/** n8n keeps its SQLite database, encryption config and binary data under N8N_USER_FOLDER/.n8n. */
export function userFolder(mode: StackMode): string {
  return join(ROOT, mode === 'demo' ? '.n8n' : '.n8n-test')
}

export function runtimeDir(mode: StackMode): string {
  return join(ROOT, '.runtime', mode)
}

export function assertN8nInstalled(): void {
  if (!existsSync(N8N_BIN)) {
    throw new Error(`n8n is not installed in tools/n8n. Run "npm run setup:n8n" first (expected ${N8N_BIN}).`)
  }
}
