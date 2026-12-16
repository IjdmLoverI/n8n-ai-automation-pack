/** Fixed workflow ids, so imports overwrite instead of duplicating and settings can point at the error workflow. */
export const WORKFLOW_IDS = {
  leadCapture: 'packLeadCapture1',
  invoiceInbox: 'packInvoiceInbx2',
  supportTriage: 'packSupportTria3',
  adsReport: 'packAdsReport004',
  errorHandler: 'packErrorHandler',
} as const

export const ERROR_WORKFLOW_ID = WORKFLOW_IDS.errorHandler
