import { SAMPLE_PAYLOADS } from './payloads.ts'

export { SAMPLE_PAYLOADS } from './payloads.ts'

/** Files written to samples/<workflow>/ for the docs. Each is a request body you can send as-is. */
export const SAMPLES_BY_WORKFLOW: Record<string, Record<string, unknown>> = {
  '01-lead-capture': {
    'hot-lead': SAMPLE_PAYLOADS.leadHot,
    'cold-lead': SAMPLE_PAYLOADS.leadCold,
    'spam-lead': SAMPLE_PAYLOADS.leadSpam,
    'existing-contact': SAMPLE_PAYLOADS.leadExisting,
    'invalid-lead': { name: '', email: 'not-an-email', message: '' },
  },
  '02-invoice-inbox': {
    'deliver-valid-invoice': {
      from: 'billing@brightloom-supply.test',
      subject: 'Invoice INV-2026-0412',
      text: 'Please find our invoice attached.',
      attachments: [{ sampleInvoice: 'brightloom' }],
    },
    'deliver-invoice-with-wrong-total': {
      from: 'invoices@kestrel-hosting.test',
      subject: 'Your November invoice',
      text: 'Invoice attached.',
      attachments: [{ sampleInvoice: 'kestrel' }],
    },
    'check-inbox-now': {},
  },
  '03-support-triage': {
    'billing-en': SAMPLE_PAYLOADS.ticketBilling,
    'shipping-es': SAMPLE_PAYLOADS.ticketShippingEs,
    'technical-de': SAMPLE_PAYLOADS.ticketTechnicalDe,
    'invalid-ticket': { subject: 'No email', body: '' },
  },
  '04-ads-report': {
    'run-for-date': { date: '2026-11-05' },
    'run-for-yesterday': {},
  },
  '05-error-handler': {
    'fault-crm-503-once': { service: 'crm', status: 503, times: 1 },
    'fault-sheets-reset-twice': { service: 'sheets', status: 'reset', times: 2, pathIncludes: 'Leads' },
    'fault-meta-400-permanent': {
      service: 'meta',
      status: 400,
      times: 3,
      body: { error: { message: 'Invalid OAuth access token - Cannot parse access token', type: 'OAuthException', code: 190 } },
    },
  },
}
