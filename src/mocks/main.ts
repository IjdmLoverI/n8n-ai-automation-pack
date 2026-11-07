import { startMockServer } from './server.ts'

const mocks = await startMockServer()
console.log(`[mocks] demo services listening on ${mocks.url} (inspector: ${mocks.url}/__inspector/)`)

function shutdown(): void {
  mocks.close().finally(() => process.exit(0))
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
