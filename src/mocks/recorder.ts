import type { IncomingMessage } from 'node:http'

export const SERVICES = ['crm', 'sheets', 'slack', 'telegram', 'meta', 'mail', 'llm'] as const
export type ServiceName = (typeof SERVICES)[number]

export interface RecordedRequest {
  seq: number
  at: string
  service: ServiceName
  method: string
  path: string
  query: Record<string, string>
  headers: Record<string, string>
  body: unknown
  status: number
  response: unknown
  fault?: string
  durationMs: number
}

export interface Fault {
  id: number
  service: ServiceName
  method?: string
  /** Substring the request path must contain. */
  pathIncludes?: string
  /** HTTP status to answer with, or "reset" to drop the connection. */
  status: number | 'reset'
  body?: unknown
  /** How many matching requests fail before the fault expires. */
  remaining: number
}

const SECRET_HEADERS = new Set(['authorization', 'x-api-key', 'x-n8n-api-key', 'cookie'])
const MAX_RECORDS = 2000

/** Shows enough of a token to tell credentials apart without printing it in full. */
export function redact(value: string): string {
  const [scheme, token] = value.includes(' ') ? value.split(/\s+/, 2) : ['', value]
  const secret = token ?? ''
  const visible = secret.length > 8 ? `${secret.slice(0, 6)}…` : '…'
  return scheme ? `${scheme} ${visible}` : visible
}

export function cleanHeaders(headers: IncomingMessage['headers']): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, raw] of Object.entries(headers)) {
    if (raw === undefined) continue
    const value = Array.isArray(raw) ? raw.join(', ') : raw
    out[key] = SECRET_HEADERS.has(key) ? redact(value) : value
  }
  return out
}

/** Telegram puts the bot token in the path; keep it out of the inspector. */
export function redactPath(service: ServiceName, path: string): string {
  if (service === 'telegram') return path.replace(/^\/bot[^/]+/, '/bot<token>')
  if (service === 'slack') return path.replace(/^(\/services\/[^/]+\/[^/]+\/).+$/, '$1<secret>')
  return path
}

export class Recorder {
  private records: RecordedRequest[] = []
  private faults: Fault[] = []
  private seq = 0
  private faultSeq = 0

  record(entry: Omit<RecordedRequest, 'seq' | 'at'>): RecordedRequest {
    const record = { seq: ++this.seq, at: new Date().toISOString(), ...entry }
    this.records.push(record)
    if (this.records.length > MAX_RECORDS) this.records.splice(0, this.records.length - MAX_RECORDS)
    return record
  }

  list(filter: { service?: string; since?: number } = {}): RecordedRequest[] {
    return this.records.filter(
      (r) => (!filter.service || r.service === filter.service) && (!filter.since || r.seq > filter.since),
    )
  }

  get lastSeq(): number {
    return this.seq
  }

  addFault(fault: Omit<Fault, 'id' | 'remaining'> & { times?: number }): Fault {
    const { times, ...rest } = fault
    const created: Fault = { ...rest, id: ++this.faultSeq, remaining: Math.max(1, times ?? 1) }
    this.faults.push(created)
    return created
  }

  listFaults(): Fault[] {
    return [...this.faults]
  }

  clearFaults(): void {
    this.faults = []
  }

  /** Returns the first matching fault and uses up one of its shots. */
  takeFault(service: ServiceName, method: string, path: string): Fault | undefined {
    const fault = this.faults.find(
      (f) =>
        f.service === service &&
        (!f.method || f.method.toUpperCase() === method) &&
        (!f.pathIncludes || path.includes(f.pathIncludes)),
    )
    if (!fault) return undefined
    fault.remaining -= 1
    if (fault.remaining <= 0) this.faults = this.faults.filter((f) => f !== fault)
    return fault
  }

  reset(): void {
    this.records = []
    this.faults = []
  }
}
