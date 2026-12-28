import { inject } from 'vitest'
import { N8nPublicApi, type ExecutionSummary } from '../../src/harness/n8n-api.ts'
import type { RecordedRequest } from '../../src/mocks/recorder.ts'

export const n8nUrl = inject('n8nUrl')
export const mockUrl = inject('mockUrl')
export const api = new N8nPublicApi(n8nUrl, inject('apiKey'))

export interface HttpResult<T = unknown> {
  status: number
  body: T
  text: string
}

export async function request<T = unknown>(url: string, init: RequestInit = {}): Promise<HttpResult<T>> {
  const res = await fetch(url, init)
  const text = await res.text()
  let body: unknown = text
  try {
    body = JSON.parse(text)
  } catch {
    // not JSON
  }
  return { status: res.status, body: body as T, text }
}

export function postWebhook<T = unknown>(path: string, payload: unknown = {}, key = 'demo-webhook-key'): Promise<HttpResult<T>> {
  return request<T>(`${n8nUrl}/webhook/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-webhook-key': key },
    body: JSON.stringify(payload),
  })
}

/** Polls until `check` returns a value other than undefined/false, or fails with the last error. */
export async function waitFor<T>(label: string, check: () => Promise<T | undefined | false> | T | undefined | false, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      const value = await check()
      if (value !== undefined && value !== false) return value
    } catch (error) {
      lastError = error
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${(lastError as Error).message}` : ''}`)
}

export interface SheetsTab {
  headers: string[]
  rows: (string | number | boolean)[][]
}

export interface MockState {
  crm: { contacts: { id: string; properties: Record<string, string> }[]; deals: { id: string; properties: Record<string, string>; associations?: { contacts: string[] } }[] }
  sheets: Record<string, SheetsTab>
  slack: { channels: Record<string, string>; messages: { ts: string; channel: string; via: string; text: string; thread_ts?: string; blocks?: unknown }[] }
  telegram: { messages: { chat_id: string; text: string; parse_mode?: string }[] }
  mail: {
    inbox: { id: string; seen: boolean }[]
    sent: { to: string; subject: string; text: string; inReplyTo?: string }[]
    drafts: { to: string; subject: string; text: string }[]
  }
  llm: { calls: { api: string; model: string; task: string; mode: string }[] }
}

/** Waits until no execution is running, so one test's tail cannot land in the next test's mocks. */
export async function settle(timeoutMs = 90_000): Promise<void> {
  await waitFor('running executions to finish', async () => (await api.executions({ status: 'running', limit: 5 })).length === 0, timeoutMs)
}

export const mock = {
  async reset(): Promise<void> {
    await settle()
    await request(`${mockUrl}/__inspector/api/reset`, { method: 'POST' })
  },
  async state(): Promise<MockState> {
    const res = await request<{ services: MockState }>(`${mockUrl}/__inspector/api/state`)
    return res.body.services
  },
  async requests(service?: string): Promise<RecordedRequest[]> {
    const res = await request<{ requests: RecordedRequest[] }>(`${mockUrl}/__inspector/api/requests${service ? `?service=${service}` : ''}`)
    return res.body.requests
  },
  async fault(spec: Record<string, unknown>): Promise<void> {
    await request(`${mockUrl}/__inspector/api/faults`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(spec),
    })
  },
  async deliverInvoice(sampleInvoice: string, from: string, subject: string): Promise<void> {
    const res = await request(`${mockUrl}/mail/mailboxes/invoices/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer demo-mail-token' },
      body: JSON.stringify({ from, subject, text: 'Invoice attached.', attachments: [{ sampleInvoice }] }),
    })
    if (res.status !== 201) throw new Error(`deliver failed: ${res.text}`)
  },
}

/** Row objects keyed by the sheet's header row. */
export function rowsOf(tab: SheetsTab | undefined): Record<string, string>[] {
  if (!tab) return []
  return tab.rows.map((row) => Object.fromEntries(tab.headers.map((h, i) => [h, String(row[i] ?? '')])))
}

export async function executionsOf(workflowId: string): Promise<ExecutionSummary[]> {
  return api.executions({ workflowId, limit: 100 })
}

export function urlsIn(text: string): string[] {
  return text.match(/https?:\/\/[^\s>|]+/g) ?? []
}
