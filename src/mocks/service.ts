import type { MockRequest, MockResponse, Router } from './http.ts'
import type { ServiceName } from './recorder.ts'

export interface MockService {
  name: ServiceName
  /** Path prefix on the mock server, e.g. "/crm". */
  prefix: string
  router: Router
  /** Runs before routing; return a response to reject the request (missing or wrong credentials). */
  authorize?: (req: Omit<MockRequest, 'params'>) => MockResponse | undefined
  reset: () => void
  snapshot: () => unknown
}

let clock: () => Date = () => new Date()

/** Lets tests freeze time so ids and timestamps are stable. */
export function setClock(next: () => Date): void {
  clock = next
}

export function now(): Date {
  return clock()
}
