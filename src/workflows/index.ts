import type { N8nWorkflow } from '../builder/workflow.ts'
import { adsReport } from './ads-report.ts'
import { errorHandler } from './error-handler.ts'
import { WORKFLOW_IDS } from './ids.ts'
import { invoiceInbox } from './invoice-inbox.ts'
import { leadCapture } from './lead-capture.ts'
import { supportTriage } from './support-triage.ts'

export { ERROR_WORKFLOW_ID, WORKFLOW_IDS } from './ids.ts'

export interface CatalogEntry {
  slug: string
  id: string
  name: string
  build: () => N8nWorkflow
}

export const WORKFLOW_CATALOG: CatalogEntry[] = [
  { slug: '01-lead-capture', id: WORKFLOW_IDS.leadCapture, name: 'Lead capture with AI qualification', build: leadCapture },
  { slug: '02-invoice-inbox', id: WORKFLOW_IDS.invoiceInbox, name: 'Invoice inbox to accounting with approval', build: invoiceInbox },
  { slug: '03-support-triage', id: WORKFLOW_IDS.supportTriage, name: 'Support triage with human approval', build: supportTriage },
  { slug: '04-ads-report', id: WORKFLOW_IDS.adsReport, name: 'Daily Meta Ads report with AI summary', build: adsReport },
  { slug: '05-error-handler', id: WORKFLOW_IDS.errorHandler, name: 'Global error handler', build: errorHandler },
]

export function buildAllWorkflows(): { slug: string; workflow: N8nWorkflow }[] {
  return WORKFLOW_CATALOG.map((entry) => {
    const workflow = entry.build()
    if (workflow.id !== entry.id || workflow.name !== entry.name) throw new Error(`Catalog entry ${entry.slug} does not match its workflow`)
    return { slug: entry.slug, workflow }
  })
}
