import type { OwnerAccount } from './env.ts'

/**
 * Client for the parts of n8n the harness needs: the internal REST API for first-run setup
 * (owner account, API key) and the public API for activation and executions.
 */

export interface ClientOptions {
  fetch?: typeof fetch
  /** How long 503 answers are retried before the request gives up. */
  retryForMs?: number
}

export class N8nApiError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'N8nApiError'
    this.status = status
  }
}

const DEFAULT_RETRY_MS = 180_000

/**
 * fetch that waits out 503 answers. Right after a start n8n can answer "Database is not ready!" for a
 * while when its first database ping times out, which happens on a slow or busy machine.
 */
export async function fetchPast503(fetchImpl: typeof fetch, url: string, init: RequestInit, retryForMs: number): Promise<Response> {
  const deadline = Date.now() + retryForMs
  let delay = 500
  for (;;) {
    const res = await fetchImpl(url, init)
    if (res.status !== 503 || Date.now() + delay > deadline) return res
    await res.arrayBuffer().catch(() => undefined)
    await new Promise((r) => setTimeout(r, delay))
    delay = Math.min(delay * 2, 5000)
  }
}

export class N8nRestSession {
  private cookie = ''
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly retryForMs: number

  constructor(baseUrl: string, options: ClientOptions = {}) {
    this.baseUrl = baseUrl
    this.fetchImpl = options.fetch ?? fetch
    this.retryForMs = options.retryForMs ?? DEFAULT_RETRY_MS
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
    const init: RequestInit = {
      method,
      headers: {
        'content-type': 'application/json',
        ...(this.cookie ? { cookie: this.cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }
    const res = await fetchPast503(this.fetchImpl, `${this.baseUrl}/rest${path}`, init, this.retryForMs)
    const setCookie = res.headers.getSetCookie().find((c) => c.startsWith('n8n-auth='))
    if (setCookie) this.cookie = setCookie.split(';')[0] ?? ''
    const text = await res.text()
    let parsed: unknown = text
    try {
      parsed = text ? JSON.parse(text) : undefined
    } catch {
      // keep text
    }
    const data = (parsed as { data?: T } | undefined)?.data ?? (parsed as T)
    return { status: res.status, data }
  }

  get authCookie(): string {
    return this.cookie
  }

  /** Creates the owner on a fresh instance, or signs in when the owner already exists. */
  async ensureOwner(owner: OwnerAccount): Promise<'created' | 'existing'> {
    const setup = await this.request('POST', '/owner/setup', owner)
    if (setup.status === 200) return 'created'
    const login = await this.request('POST', '/login', { emailOrLdapLoginId: owner.email, password: owner.password })
    if (login.status !== 200) {
      throw new Error(`Could not set up or sign in the n8n owner (setup ${setup.status}, login ${login.status}: ${JSON.stringify(login.data)})`)
    }
    return 'existing'
  }

  async createApiKey(label: string): Promise<string> {
    const scopes = await this.request<string[]>('GET', '/api-keys/scopes')
    const created = await this.request<{ rawApiKey?: string; apiKey?: string }>('POST', '/api-keys', {
      label,
      expiresAt: null,
      scopes: Array.isArray(scopes.data) ? scopes.data : [],
    })
    const key = created.data?.rawApiKey ?? created.data?.apiKey
    if (created.status !== 200 || !key) throw new Error(`Could not create an n8n API key: ${created.status} ${JSON.stringify(created.data)}`)
    return key
  }
}

export interface ExecutionSummary {
  id: string
  finished: boolean
  mode: string
  status: string
  retryOf?: string | null
  retrySuccessId?: string | null
  startedAt: string
  stoppedAt?: string | null
  workflowId: string
}

export class N8nPublicApi {
  private readonly baseUrl: string
  private readonly apiKey: string
  private readonly fetchImpl: typeof fetch
  private readonly retryForMs: number

  constructor(baseUrl: string, apiKey: string, options: ClientOptions = {}) {
    this.baseUrl = baseUrl
    this.apiKey = apiKey
    this.fetchImpl = options.fetch ?? fetch
    this.retryForMs = options.retryForMs ?? DEFAULT_RETRY_MS
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const init: RequestInit = {
      method,
      headers: { 'x-n8n-api-key': this.apiKey, accept: 'application/json', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }
    const res = await fetchPast503(this.fetchImpl, `${this.baseUrl}/api/v1${path}`, init, this.retryForMs)
    const text = await res.text()
    if (!res.ok) throw new N8nApiError(`n8n API ${method} ${path} -> ${res.status}: ${text}`, res.status)
    return (text ? JSON.parse(text) : undefined) as T
  }

  /** False only when n8n rejects the key; any other failure is thrown instead of being taken for a bad key. */
  async isValid(): Promise<boolean> {
    try {
      await this.request('GET', '/workflows?limit=1')
      return true
    } catch (error) {
      if (error instanceof N8nApiError && (error.status === 401 || error.status === 403)) return false
      throw error
    }
  }

  /** n8n 2.x calls activation "publishing". */
  publish(workflowId: string): Promise<unknown> {
    return this.request('POST', `/workflows/${workflowId}/publish`, {})
  }

  async unpublish(workflowId: string): Promise<void> {
    try {
      await this.request('POST', `/workflows/${workflowId}/unpublish`, {})
    } catch (error) {
      if (!(error instanceof N8nApiError && error.status === 404)) throw error
    }
  }

  async executions(query: { workflowId?: string; status?: string; limit?: number; includeData?: boolean } = {}): Promise<ExecutionSummary[]> {
    const params = new URLSearchParams()
    if (query.workflowId) params.set('workflowId', query.workflowId)
    if (query.status) params.set('status', query.status)
    if (query.includeData) params.set('includeData', 'true')
    params.set('limit', String(query.limit ?? 50))
    const result = await this.request<{ data: ExecutionSummary[] }>('GET', `/executions?${params}`)
    return result.data
  }

  execution(id: string, includeData = false): Promise<ExecutionSummary & { data?: unknown }> {
    return this.request('GET', `/executions/${id}${includeData ? '?includeData=true' : ''}`)
  }
}
