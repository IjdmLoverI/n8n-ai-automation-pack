import { renderPdf, type PdfLine } from './pdf.ts'

/** Fictional sample invoices. "kestrel" has a total that does not add up, to exercise validation. */

export interface SampleInvoice {
  key: string
  vendor: string
  vendorAddress: string
  vendorEmail: string
  number: string
  issueDate: string
  dueDate: string
  currency: string
  lines: { description: string; quantity: number; unitPrice: number }[]
  taxLabel: string
  taxRate: number
  /** Printed total; when set it overrides the computed one. */
  printedTotal?: number
}

export const SAMPLE_INVOICES: Record<string, SampleInvoice> = {
  brightloom: {
    key: 'brightloom',
    vendor: 'Brightloom Office Supply (demo)',
    vendorAddress: '14 Larkspur Row, Fairhaven FV 20914',
    vendorEmail: 'billing@brightloom-supply.test',
    number: 'INV-2026-0412',
    issueDate: '2026-11-02',
    dueDate: '2026-12-02',
    currency: 'USD',
    lines: [
      { description: 'Ergonomic task chair', quantity: 2, unitPrice: 149 },
      { description: 'Standing desk frame', quantity: 1, unitPrice: 389 },
      { description: 'Cable tray, pack of 4', quantity: 3, unitPrice: 18.5 },
    ],
    taxLabel: 'Sales tax 8%',
    taxRate: 0.08,
  },
  kestrel: {
    key: 'kestrel',
    vendor: 'Kestrel Cloud Hosting (demo)',
    vendorAddress: '3 Quayside Lane, Port Elloway PE 4410',
    vendorEmail: 'invoices@kestrel-hosting.test',
    number: 'KCH-88213',
    issueDate: '2026-11-01',
    dueDate: '2026-11-15',
    currency: 'EUR',
    lines: [
      { description: 'Managed VPS, November', quantity: 1, unitPrice: 120 },
      { description: 'Backup storage 500 GB', quantity: 1, unitPrice: 15 },
    ],
    taxLabel: 'VAT 20%',
    taxRate: 0.2,
    printedTotal: 172,
  },
}

const money = (n: number) => n.toFixed(2)

export function invoiceTotals(invoice: SampleInvoice) {
  const subtotal = Math.round(invoice.lines.reduce((sum, l) => sum + l.quantity * l.unitPrice, 0) * 100) / 100
  const tax = Math.round(subtotal * invoice.taxRate * 100) / 100
  const total = invoice.printedTotal ?? Math.round((subtotal + tax) * 100) / 100
  return { subtotal, tax, total }
}

export function invoiceLines(invoice: SampleInvoice): PdfLine[] {
  const { subtotal, tax, total } = invoiceTotals(invoice)
  const row = (a: string, b: string, c: string, d: string) =>
    `${a.padEnd(30)}${b.padStart(5)}${c.padStart(13)}${d.padStart(12)}`
  return [
    { text: invoice.vendor, font: 'bold', size: 16 },
    { text: invoice.vendorAddress },
    { text: invoice.vendorEmail },
    { text: 'INVOICE', font: 'bold', size: 14, gapBefore: 14 },
    { text: `Invoice number: ${invoice.number}` },
    { text: `Invoice date: ${invoice.issueDate}` },
    { text: `Due date: ${invoice.dueDate}` },
    { text: `Currency: ${invoice.currency}` },
    { text: 'Bill to: Larchmere Goods (demo), accounts@larchmere-goods.test' },
    { text: row('Description', 'Qty', 'Unit price', 'Amount'), font: 'mono', gapBefore: 12 },
    ...invoice.lines.map((l) => ({
      text: row(l.description, String(l.quantity), money(l.unitPrice), money(l.quantity * l.unitPrice)),
      font: 'mono' as const,
    })),
    { text: `Subtotal: ${money(subtotal)}`, gapBefore: 10 },
    { text: `${invoice.taxLabel}: ${money(tax)}` },
    { text: `Total due: ${money(total)} ${invoice.currency}`, font: 'bold' },
    { text: 'Payment terms: bank transfer within the due date. Sample document for a demo.', gapBefore: 14, size: 8 },
  ]
}

export function invoicePdf(invoice: SampleInvoice): Buffer {
  return renderPdf(invoiceLines(invoice))
}

/** The text layer of the PDF, as a PDF text extractor would return it. */
export function invoiceText(invoice: SampleInvoice): string {
  return invoiceLines(invoice)
    .map((line) => line.text)
    .join('\n')
}
