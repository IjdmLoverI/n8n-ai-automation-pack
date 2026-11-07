/** A1 notation helpers for the Sheets mock ("Leads!A2:K", "'Q3 Ads'!B5", "Invoices"). */

export interface A1Range {
  sheet: string
  /** 1-based, inclusive. Undefined means "from the first row". */
  startRow?: number
  endRow?: number
  /** 0-based, inclusive. Undefined means "from the first column". */
  startCol?: number
  endCol?: number
}

export function columnToIndex(letters: string): number {
  let index = 0
  for (const char of letters.toUpperCase()) index = index * 26 + (char.charCodeAt(0) - 64)
  return index - 1
}

export function indexToColumn(index: number): string {
  let n = index + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

const CELL_RE = /^([A-Za-z]*)(\d*)$/

function parseCell(cell: string): { col?: number; row?: number } {
  const match = CELL_RE.exec(cell)
  if (!match) throw new Error(`Invalid cell reference "${cell}"`)
  const [, letters = '', digits = ''] = match
  return {
    col: letters ? columnToIndex(letters) : undefined,
    row: digits ? Number(digits) : undefined,
  }
}

export function parseA1(input: string): A1Range {
  const bang = input.lastIndexOf('!')
  const rawSheet = bang === -1 ? input : input.slice(0, bang)
  const sheet = rawSheet.replace(/^'(.*)'$/, '$1').replace(/''/g, "'")
  if (!sheet) throw new Error(`Range "${input}" has no sheet name`)
  if (bang === -1) return { sheet }

  const [from = '', to] = input.slice(bang + 1).split(':')
  const start = parseCell(from)
  const end = to === undefined ? start : parseCell(to)
  return { sheet, startRow: start.row, startCol: start.col, endRow: end.row, endCol: end.col }
}

export function formatA1(range: Required<Pick<A1Range, 'sheet' | 'startRow' | 'startCol'>> & A1Range): string {
  const sheet = /^[A-Za-z0-9_]+$/.test(range.sheet) ? range.sheet : `'${range.sheet.replace(/'/g, "''")}'`
  const start = `${indexToColumn(range.startCol)}${range.startRow}`
  if (range.endRow === undefined && range.endCol === undefined) return `${sheet}!${start}`
  const end = `${indexToColumn(range.endCol ?? range.startCol)}${range.endRow ?? range.startRow}`
  return start === end ? `${sheet}!${start}` : `${sheet}!${start}:${end}`
}
