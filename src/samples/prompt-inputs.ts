import { invoiceText, SAMPLE_INVOICES, type SampleInvoice } from '../mocks/invoices.ts'
import type { PromptName } from '../prompts/index.ts'
import { SAMPLE_PAYLOADS } from './payloads.ts'

const invoice = (key: string): string => invoiceText(SAMPLE_INVOICES[key] as SampleInvoice)

const SAMPLE_KPIS = {
  date: '2026-11-05',
  currency: 'USD',
  totals: { name: 'All campaigns', spend: 412.37, revenue: 1290.4, roas: 3.13, cpa: 18.74, ctr: 1.42, conversions: 22 },
  previous: { name: 'Prior day', spend: 398.1, revenue: 1102.9, roas: 2.77, cpa: 20.95, ctr: 1.38, conversions: 19 },
  campaigns: [
    { name: 'Prospecting - Winter Bundle', spend: 168.2, revenue: 402.5, roas: 2.39, cpa: 24.03, ctr: 1.08, conversions: 7 },
    { name: 'Retargeting - Cart Abandoners', spend: 61.4, revenue: 497.1, roas: 8.1, cpa: 8.77, ctr: 2.71, conversions: 7 },
    { name: 'Lookalike - Newsletter Readers', spend: 104.9, revenue: 96, roas: 0.92, cpa: 52.45, ctr: 0.79, conversions: 2 },
    { name: 'Catalog - Best Sellers', spend: 77.87, revenue: 294.8, roas: 3.79, cpa: 12.98, ctr: 1.61, conversions: 6 },
  ],
}

/** Inputs for `npm run prompt-check`, two per prompt where the behaviour differs. */
export const PROMPT_CHECK_INPUTS: Record<PromptName, Record<string, Record<string, unknown>>> = {
  leadQualification: {
    'hot B2B lead': { lead: SAMPLE_PAYLOADS.leadHot },
    spam: { lead: SAMPLE_PAYLOADS.leadSpam },
  },
  leadReply: {
    'quote request': { lead: SAMPLE_PAYLOADS.leadHot, qualification: { score: 92, intent: 'purchase' } },
  },
  invoiceExtraction: {
    'clean invoice': { invoiceText: invoice('brightloom') },
    'wrong total': { invoiceText: invoice('kestrel') },
  },
  supportTriage: {
    'billing, English': { ticket: SAMPLE_PAYLOADS.ticketBilling },
    'shipping, Spanish': { ticket: SAMPLE_PAYLOADS.ticketShippingEs },
  },
  supportReply: {
    'shipping, Spanish': {
      ticket: SAMPLE_PAYLOADS.ticketShippingEs,
      triage: { category: 'shipping', urgency: 'normal', sentiment: 'neutral', language: 'es' },
    },
  },
  adsSummary: {
    'normal day': { kpis: SAMPLE_KPIS },
  },
}
