import { asRecord, bearerToken, json, Router, type MockRequest } from '../http.ts'
import type { MockService } from '../service.ts'
import { formatA1, parseA1, type A1Range } from './a1.ts'

/** Google Sheets API v4 subset: values.get, values.update, values.append and spreadsheet metadata. */

type Cell = string | number | boolean
type Grid = Cell[][]

export const DEMO_TABS: Record<string, string[]> = {
  Leads: [
    'received_at',
    'name',
    'email',
    'company',
    'source',
    'score',
    'intent',
    'summary',
    'crm_contact_id',
    'status',
    'execution_id',
  ],
  Invoices: [
    'received_at',
    'message_id',
    'vendor',
    'invoice_number',
    'issue_date',
    'due_date',
    'currency',
    'subtotal',
    'tax',
    'total',
    'line_items',
    'status',
    'issues',
    'approval_token',
    'decided_at',
  ],
  Tickets: [
    'received_at',
    'ticket_id',
    'customer_email',
    'subject',
    'category',
    'urgency',
    'sentiment',
    'language',
    'route',
    'status',
    'slack_ts',
  ],
  AdsDaily: [
    'date',
    'spend',
    'impressions',
    'clicks',
    'ctr',
    'cpc',
    'conversions',
    'cpa',
    'revenue',
    'roas',
    'headline',
  ],
  RetryLog: ['logged_at', 'root_execution_id', 'execution_id', 'workflow', 'node', 'attempt', 'delay_seconds', 'error'],
  DeadLetter: [
    'logged_at',
    'workflow_id',
    'workflow',
    'execution_id',
    'execution_url',
    'node',
    'error',
    'reason',
    'attempts',
  ],
}

function googleError(status: number, message: string, statusText: string) {
  return json(status, { error: { code: status, message, status: statusText } })
}

function lastFilledRow(grid: Grid): number {
  for (let i = grid.length - 1; i >= 0; i--) {
    if ((grid[i] ?? []).some((cell) => cell !== '' && cell !== undefined)) return i + 1
  }
  return 0
}

function coerce(value: unknown, inputOption: string): Cell {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number' || typeof value === 'boolean') return value
  const str = typeof value === 'string' ? value : JSON.stringify(value)
  if (inputOption === 'USER_ENTERED' && /^-?\d+(\.\d+)?$/.test(str.trim())) return Number(str)
  return str
}

export function createSheetsService(token: string, spreadsheetId: string): MockService & {
  tabs: Map<string, Grid>
} {
  const tabs = new Map<string, Grid>()

  function seed(): void {
    tabs.clear()
    for (const [title, headers] of Object.entries(DEMO_TABS)) tabs.set(title, [[...headers]])
  }

  function resolve(req: MockRequest): { grid: Grid; range: A1Range } | ReturnType<typeof googleError> {
    if (req.params.id !== spreadsheetId) return googleError(404, 'Requested entity was not found.', 'NOT_FOUND')
    let range: A1Range
    try {
      range = parseA1(req.params.range ?? '')
    } catch (error) {
      return googleError(400, `Unable to parse range: ${(error as Error).message}`, 'INVALID_ARGUMENT')
    }
    const grid = tabs.get(range.sheet)
    if (!grid) return googleError(400, `Unable to parse range: ${req.params.range}`, 'INVALID_ARGUMENT')
    return { grid, range }
  }

  function writeRows(grid: Grid, startRow: number, startCol: number, rows: unknown[][], inputOption: string) {
    rows.forEach((row, r) => {
      const target = (grid[startRow - 1 + r] ??= [])
      row.forEach((value, c) => {
        while (target.length < startCol + c) target.push('')
        target[startCol + c] = coerce(value, inputOption)
      })
    })
    for (let i = 0; i < grid.length; i++) grid[i] ??= []
  }

  function readValues(req: MockRequest) {
    const resolved = resolve(req)
    if ('status' in resolved) return resolved
    const { grid, range } = resolved
    const startRow = range.startRow ?? 1
    const startCol = range.startCol ?? 0
    const endRow = Math.min(range.endRow ?? grid.length, grid.length)
    const values: string[][] = []
    for (let r = startRow; r <= endRow; r++) {
      const row = grid[r - 1] ?? []
      const endCol = range.endCol ?? row.length - 1
      values.push(row.slice(startCol, endCol + 1).map((cell) => String(cell)))
    }
    while (values.length && (values.at(-1) ?? []).every((cell) => cell === '')) values.pop()
    const body: Record<string, unknown> = {
      range: formatA1({ ...range, startRow, startCol, endRow: range.endRow ?? Math.max(grid.length, startRow) }),
      majorDimension: 'ROWS',
    }
    if (values.length) body.values = values
    return json(200, body)
  }

  function rowsFrom(body: unknown): unknown[][] | undefined {
    const values = asRecord(body).values
    return Array.isArray(values) && values.every(Array.isArray) ? (values as unknown[][]) : undefined
  }

  const router = new Router()

  router.get('/v4/spreadsheets/:id', (req) => {
    if (req.params.id !== spreadsheetId) return googleError(404, 'Requested entity was not found.', 'NOT_FOUND')
    return json(200, {
      spreadsheetId,
      properties: { title: 'Demo Ops Workbook', locale: 'en_US', timeZone: 'Etc/GMT' },
      sheets: [...tabs.keys()].map((title, index) => ({ properties: { sheetId: index, title, index } })),
    })
  })

  router.get('/v4/spreadsheets/:id/values/:range', readValues)

  router.put('/v4/spreadsheets/:id/values/:range', (req) => {
    const resolved = resolve(req)
    if ('status' in resolved) return resolved
    const rows = rowsFrom(req.body)
    if (!rows) return googleError(400, 'Invalid JSON payload: "values" must be a list of rows.', 'INVALID_ARGUMENT')
    const inputOption = req.query.get('valueInputOption')
    if (!inputOption) return googleError(400, "'valueInputOption' is required but not specified", 'INVALID_ARGUMENT')
    const { grid, range } = resolved
    const startRow = range.startRow ?? 1
    const startCol = range.startCol ?? 0
    writeRows(grid, startRow, startCol, rows, inputOption)
    const width = Math.max(0, ...rows.map((row) => row.length))
    return json(200, {
      spreadsheetId,
      updatedRange: formatA1({ sheet: range.sheet, startRow, startCol, endRow: startRow + rows.length - 1, endCol: startCol + width - 1 }),
      updatedRows: rows.length,
      updatedColumns: width,
      updatedCells: rows.reduce((sum, row) => sum + row.length, 0),
    })
  })

  router.post('/v4/spreadsheets/:id/values/:range', (req) => {
    const raw = req.params.range ?? ''
    if (!raw.endsWith(':append')) return googleError(404, 'Method not found.', 'NOT_FOUND')
    const resolved = resolve({ ...req, params: { ...req.params, range: raw.slice(0, -':append'.length) } })
    if ('status' in resolved) return resolved
    const rows = rowsFrom(req.body)
    if (!rows) return googleError(400, 'Invalid JSON payload: "values" must be a list of rows.', 'INVALID_ARGUMENT')
    const inputOption = req.query.get('valueInputOption')
    if (!inputOption) return googleError(400, "'valueInputOption' is required but not specified", 'INVALID_ARGUMENT')
    const { grid, range } = resolved
    const startCol = range.startCol ?? 0
    const tableEnd = lastFilledRow(grid)
    const startRow = tableEnd + 1
    writeRows(grid, startRow, startCol, rows, inputOption)
    const width = Math.max(0, ...rows.map((row) => row.length))
    const headerWidth = (grid[0] ?? []).length
    return json(200, {
      spreadsheetId,
      tableRange: formatA1({ sheet: range.sheet, startRow: 1, startCol: 0, endRow: Math.max(tableEnd, 1), endCol: Math.max(headerWidth, 1) - 1 }),
      updates: {
        spreadsheetId,
        updatedRange: formatA1({ sheet: range.sheet, startRow, startCol, endRow: startRow + rows.length - 1, endCol: startCol + width - 1 }),
        updatedRows: rows.length,
        updatedColumns: width,
        updatedCells: rows.reduce((sum, row) => sum + row.length, 0),
      },
    })
  })

  seed()

  return {
    name: 'sheets',
    prefix: '/sheets',
    router,
    tabs,
    authorize: (req) =>
      bearerToken(req.headers) === token
        ? undefined
        : googleError(401, 'Request is missing required authentication credential.', 'UNAUTHENTICATED'),
    reset: seed,
    snapshot: () =>
      Object.fromEntries(
        [...tabs.entries()].map(([title, grid]) => {
          const [headers = [], ...rows] = grid
          return [title, { headers, rows: rows.filter((row) => row.some((cell) => cell !== '')) }]
        }),
      ),
  }
}
