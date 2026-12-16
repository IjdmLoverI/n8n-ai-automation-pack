/** Deterministic invoice field extraction from plain text (what a PDF text layer gives you). */

export interface InvoiceLine {
  description: string
  quantity: number
  unit_price: number
  amount: number
}

export interface InvoiceFields {
  vendor: string | null
  invoice_number: string | null
  issue_date: string | null
  due_date: string | null
  currency: string | null
  subtotal: number | null
  tax: number | null
  total: number | null
  line_items: InvoiceLine[]
}

const MONEY = '(-?\\d[\\d,]*\\.\\d{2})'
const SYMBOLS: Record<string, string> = { $: 'USD', '€': 'EUR', '£': 'GBP' }

function money(raw: string | undefined): number | null {
  if (!raw) return null
  const value = Number(raw.replace(/,/g, ''))
  return Number.isFinite(value) ? value : null
}

function find(text: string, re: RegExp): string | null {
  return re.exec(text)?.[1]?.trim() ?? null
}

export function extractInvoice(text: string): InvoiceFields {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

  const lineItemRe = new RegExp(`^(.+?) (\\d+(?:\\.\\d+)?) ${MONEY} ${MONEY}$`)
  const line_items: InvoiceLine[] = []
  for (const line of lines) {
    const match = lineItemRe.exec(line)
    if (!match || /^description\b/i.test(line)) continue
    const [, description = '', qty, unit, amount] = match
    line_items.push({
      description,
      quantity: Number(qty),
      unit_price: money(unit) ?? 0,
      amount: money(amount) ?? 0,
    })
  }

  const totalLine = lines.find((l) => /^total\b/i.test(l)) ?? ''
  const currency =
    find(text, /currency\s*:?\s*([A-Z]{3})\b/i)?.toUpperCase() ??
    find(totalLine, /\b([A-Z]{3})\b/) ??
    SYMBOLS[/[$€£]/.exec(text)?.[0] ?? ''] ??
    null

  return {
    vendor: lines[0] ?? null,
    invoice_number: find(text, /invoice\s*(?:number|no\.?|#)\s*[:#]?\s*([A-Z0-9][A-Z0-9/-]*)/i),
    issue_date: find(text, /invoice date\s*:?\s*(\d{4}-\d{2}-\d{2})/i),
    due_date: find(text, /due date\s*:?\s*(\d{4}-\d{2}-\d{2})/i),
    currency,
    subtotal: money(find(text, new RegExp(`subtotal\\s*:?\\s*${MONEY}`, 'i')) ?? undefined),
    tax: money(lines.map((l) => new RegExp(`^(?:[\\w ]*\\b(?:tax|vat)\\b[^:]*):\\s*${MONEY}`, 'i').exec(l)?.[1]).find(Boolean)),
    total: money(new RegExp(`^total(?: due)?\\s*:?\\s*${MONEY}`, 'i').exec(totalLine)?.[1]),
    line_items,
  }
}
