import { describe, expect, it, vi } from 'vitest'
import { N8nApiError, N8nPublicApi, N8nRestSession } from '../../src/harness/n8n-api.ts'

/** A fetch stand-in that answers with the given statuses in order and records the calls. */
function scripted(...answers: [number, unknown][]) {
  const calls: string[] = []
  const impl = vi.fn(async (input: string | URL | Request) => {
    calls.push(String(input))
    const [status, body] = answers.shift() ?? [500, { message: 'no more answers' }]
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  })
  return { impl: impl as unknown as typeof fetch, calls }
}

const notReady: [number, unknown] = [503, { code: 503, message: 'Database is not ready!' }]

describe('n8n public API client', () => {
  it('waits out "Database is not ready!" right after n8n starts', async () => {
    const { impl, calls } = scripted(notReady, notReady, [200, {}])
    const api = new N8nPublicApi('http://n8n.test', 'key', { fetch: impl, retryForMs: 10_000 })
    await api.publish('wf1')
    expect(calls).toHaveLength(3)
  })

  it('gives up on 503 after the retry window and reports the status', async () => {
    const { impl } = scripted(notReady, notReady, notReady, notReady)
    const api = new N8nPublicApi('http://n8n.test', 'key', { fetch: impl, retryForMs: 600 })
    const error = await api.publish('wf1').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(N8nApiError)
    expect((error as N8nApiError).status).toBe(503)
  })

  it('treats only 401 and 403 as an invalid key', async () => {
    expect(await new N8nPublicApi('http://n8n.test', 'k', { fetch: scripted([401, {}]).impl }).isValid()).toBe(false)
    expect(await new N8nPublicApi('http://n8n.test', 'k', { fetch: scripted([403, {}]).impl }).isValid()).toBe(false)
    expect(await new N8nPublicApi('http://n8n.test', 'k', { fetch: scripted([200, { data: [] }]).impl }).isValid()).toBe(true)
    // A server error must not make the harness create yet another key.
    const failing = new N8nPublicApi('http://n8n.test', 'k', { fetch: scripted([500, {}]).impl })
    await expect(failing.isValid()).rejects.toThrow('500')
  })

  it('ignores 404 when unpublishing a workflow that is not there yet', async () => {
    await expect(new N8nPublicApi('http://n8n.test', 'k', { fetch: scripted([404, {}]).impl }).unpublish('wf')).resolves.toBeUndefined()
    await expect(new N8nPublicApi('http://n8n.test', 'k', { fetch: scripted([400, {}]).impl }).unpublish('wf')).rejects.toThrow('400')
  })
})

describe('n8n REST session', () => {
  it('retries owner setup while the database is not ready', async () => {
    const { impl, calls } = scripted(notReady, [200, { data: {} }])
    const session = new N8nRestSession('http://n8n.test', { fetch: impl, retryForMs: 10_000 })
    expect(await session.ensureOwner({ email: 'o@x.test', password: 'p', firstName: 'O', lastName: 'W' })).toBe('created')
    expect(calls).toEqual(['http://n8n.test/rest/owner/setup', 'http://n8n.test/rest/owner/setup'])
  })
})
