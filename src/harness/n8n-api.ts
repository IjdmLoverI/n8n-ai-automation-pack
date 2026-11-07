import type { OwnerAccount } from './env.ts'

/**
 * Client for the parts of n8n the harness needs: the internal REST API for first-run setup
 * (owner account, API key) and the public API for activation and executions.
 */

export class N8nRestSession {
  private cookie = ''
  private readonly baseUrl: string

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
    const res = await fetch(`${this.baseUrl}/rest${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(this.cookie ? { cookie: this.cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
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

  constructor(baseUrl: string, apiKey: string) {
    this.baseUrl = baseUrl
    this.apiKey = apiKey
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.baseUrl}/api/v1${path}`, {
      method,
      headers: { 'x-n8n-api-key': this.apiKey, accept: 'application/json', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`n8n API ${method} ${path} -> ${res.status}: ${text}`)
    return (text ? JSON.parse(text) : undefined) as T
  }

  async isValid(): Promise<boolean> {
    try {
      await this.request('GET', '/workflows?limit=1')
      return true
    } catch {
      return false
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
      if (!/404/.test((error as Error).message)) throw error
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
