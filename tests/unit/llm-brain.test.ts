import { describe, expect, it } from 'vitest'
import { invoiceTotals, SAMPLE_INVOICES } from '../../src/mocks/invoices.ts'
import { think } from '../../src/mocks/llm/brain.ts'
import { extractInvoice } from '../../src/mocks/llm/invoice.ts'
import { qualifyLead } from '../../src/mocks/llm/lead.ts'
import { detectLanguage, triageTicket } from '../../src/mocks/llm/support.ts'
import { PROMPTS, renderUser, type PromptName } from '../../src/prompts/index.ts'
import { SAMPLE_PAYLOADS } from '../../src/samples/payloads.ts'

function ask(name: PromptName, inputs: Record<string, unknown>) {
  const prompt = PROMPTS[name]
  return think(prompt.system, renderUser(prompt.user, inputs))
}

describe('lead qualification rules', () => {
  it('scores a detailed B2B request as hot', () => {
    const result = qualifyLead(SAMPLE_PAYLOADS.leadHot)
    expect(result.intent).toBe('purchase')
    expect(result.score).toBeGreaterThanOrEqual(70)
    expect(result.signals.join(' ')).toContain('budget')
  })

  it('keeps a vague question cold and flags spam', () => {
    expect(qualifyLead(SAMPLE_PAYLOADS.leadCold).score).toBeLessThan(70)
    expect(qualifyLead(SAMPLE_PAYLOADS.leadSpam)).toMatchObject({ intent: 'spam', score: 2 })
  })
})

describe('invoice extraction rules', () => {
  it('reads the fields of the text layout used by the sample PDFs', () => {
    const sample = SAMPLE_INVOICES.brightloom
    if (!sample) throw new Error('missing sample')
    const totals = invoiceTotals(sample)
    const text = [
      sample.vendor,
      sample.vendorAddress,
      'INVOICE',
      `Invoice number: ${sample.number}`,
      `Invoice date: ${sample.issueDate}`,
      `Due date: ${sample.dueDate}`,
      'Currency: USD',
      'Description                     Qty   Unit price      Amount',
      'Ergonomic task chair              2       149.00      298.00',
      'Cable tray, pack of 4             3        18.50       55.50',
      `Subtotal: ${totals.subtotal.toFixed(2)}`,
      `Sales tax 8%: ${totals.tax.toFixed(2)}`,
      `Total due: ${totals.total.toFixed(2)} USD`,
    ].join('\n')
    expect(extractInvoice(text)).toMatchObject({
      vendor: sample.vendor,
      invoice_number: 'INV-2026-0412',
      issue_date: '2026-11-02',
      due_date: '2026-12-02',
      currency: 'USD',
      subtotal: 742.5,
      tax: 59.4,
      total: 801.9,
      line_items: [
        { description: 'Ergonomic task chair', quantity: 2, unit_price: 149, amount: 298 },
        { description: 'Cable tray, pack of 4', quantity: 3, unit_price: 18.5, amount: 55.5 },
      ],
    })
  })

  it('returns nulls instead of guessing', () => {
    expect(extractInvoice('Hello there')).toMatchObject({ invoice_number: null, total: null, line_items: [] })
  })
})

describe('support triage rules', () => {
  it('detects language, urgency and sentiment', () => {
    expect(detectLanguage('Hola, mi pedido no ha llegado y estoy esperando')).toBe('es')
    expect(detectLanguage('Hallo, ich wurde zweimal belastet, bitte')).toBe('de')
    expect(triageTicket(SAMPLE_PAYLOADS.ticketBilling)).toMatchObject({ category: 'billing', urgency: 'high', sentiment: 'negative' })
    expect(triageTicket(SAMPLE_PAYLOADS.ticketShippingEs)).toMatchObject({ category: 'shipping', language: 'es' })
  })
})

describe('mock answers match the workflow schemas', () => {
  const cases: [PromptName, Record<string, unknown>][] = [
    ['leadQualification', { lead: SAMPLE_PAYLOADS.leadHot }],
    ['leadReply', { lead: SAMPLE_PAYLOADS.leadHot, qualification: { score: 90, intent: 'purchase' } }],
    ['invoiceExtraction', { invoiceText: 'Kestrel Cloud Hosting (demo)\nInvoice number: KCH-88213\nTotal due: 172.00 EUR' }],
    ['supportTriage', { ticket: SAMPLE_PAYLOADS.ticketBilling }],
    ['supportReply', { ticket: SAMPLE_PAYLOADS.ticketShippingEs, triage: { category: 'shipping', language: 'es', urgency: 'normal' } }],
    [
      'adsSummary',
      {
        kpis: {
          date: '2026-11-06',
          totals: { name: 'All', spend: 100, revenue: 250, roas: 2.5, cpa: 10, ctr: 1.5, conversions: 10 },
          campaigns: [
            { name: 'A', spend: 60, revenue: 220, roas: 3.67, cpa: 7.5, ctr: 2, conversions: 8 },
            { name: 'B', spend: 40, revenue: 30, roas: 0.75, cpa: 20, ctr: 0.7, conversions: 2 },
          ],
        },
      },
    ],
  ]

  it.each(cases)('%s', (name, inputs) => {
    const answer = ask(name, inputs)
    expect(answer.task).toBe(PROMPTS[name].task)
    expect(() => PROMPTS[name].schema.parse(answer.value)).not.toThrow()
  })

  it('explains itself when a prompt has no task header', () => {
    expect(think('', 'What is the weather?').value).toMatch(/no deterministic rule/)
  })
})
