import { addAiStep, code, http, ifNode, respond, settingsNode, SLACK_NO_PREVIEWS, slackEscape, sticky, webhook } from '../builder/nodes.ts'
import { WorkflowBuilder, type N8nWorkflow } from '../builder/workflow.ts'
import { ERROR_WORKFLOW_ID, WORKFLOW_IDS } from './ids.ts'

const S = (key: string) => `$('Load settings').first().json.settings.${key}`
const A = (key: string) => `$('Load approval settings').first().json.settings.${key}`
const INVOICE = "$('Generate approval token').item.json"
const MATCH = "$('Match link to invoice').first().json"

const LIST_ATTACHMENTS = `
// One item per PDF attachment, so a mail with two invoices produces two rows.
const out = [];
for (const message of $json.messages ?? []) {
  for (const attachment of message.attachments ?? []) {
    if (attachment.contentType !== 'application/pdf') continue;
    out.push({ json: { messageId: message.id, from: message.from, subject: message.subject, receivedAt: message.date, attachment } });
  }
}
return out;
`

const VALIDATE = `
// The model copies the printed numbers; this node checks the arithmetic and the basics.
const source = $('List PDF attachments').item.json;
const f = $json.output;
const issues = [];
const near = (a, b) => Math.abs(a - b) <= 0.01;
const money = (n) => (typeof n === 'number' ? n.toFixed(2) : String(n));

for (const key of ['vendor', 'invoice_number', 'issue_date', 'due_date', 'currency', 'total']) {
  if (f[key] === null || f[key] === undefined || f[key] === '') issues.push('missing ' + key);
}
if (f.currency && !/^[A-Z]{3}$/.test(f.currency)) issues.push('currency is not an ISO code: ' + f.currency);
for (const [i, line] of (f.line_items ?? []).entries()) {
  if (!near(line.quantity * line.unit_price, line.amount)) issues.push('line ' + (i + 1) + ': ' + line.quantity + ' x ' + money(line.unit_price) + ' is not ' + money(line.amount));
}
const linesTotal = (f.line_items ?? []).reduce((sum, line) => sum + line.amount, 0);
if (f.subtotal !== null && f.line_items?.length && !near(linesTotal, f.subtotal)) issues.push('line items add up to ' + money(linesTotal) + ', subtotal says ' + money(f.subtotal));
if (f.subtotal !== null && f.total !== null && !near(f.subtotal + (f.tax ?? 0), f.total)) {
  issues.push('subtotal + tax = ' + money(f.subtotal + (f.tax ?? 0)) + ', total says ' + money(f.total));
}
if (f.issue_date && f.due_date && f.due_date < f.issue_date) issues.push('due date is before the issue date');

return {
  json: {
    messageId: source.messageId,
    from: source.from,
    receivedAt: source.receivedAt,
    invoice: f,
    issues,
    status: issues.length ? 'needs_review' : 'pending_approval',
  },
};
`

const FIND_ROW = `
// The approval link carries the invoice number and a one-time token stored in the Invoices sheet.
const query = $('Load approval settings').first().json.query ?? {};
const rows = $json.values ?? [];
const [header = [], ...data] = rows;
const col = (name) => header.indexOf(name);
const index = data.findIndex((row) =>
  row[col('invoice_number')] === query.invoice &&
  row[col('approval_token')] === query.token &&
  query.token &&
  row[col('status')] === 'pending_approval'
);
const decision = query.decision === 'approve' ? 'approved' : query.decision === 'reject' ? 'rejected' : null;
// These values come from the PDF and are shown in Slack and on the HTML pages.
const escapeHtml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
return [{
  json: {
    found: index !== -1 && decision !== null,
    decision,
    action: decision === 'approved' ? 'Approve' : 'Reject',
    invoiceNumber: escapeHtml(query.invoice ?? ''),
    // +2: one for the header row, one because sheet rows start at 1.
    rowNumber: index + 2,
    vendor: index === -1 ? '' : escapeHtml(data[index][col('vendor')]),
    total: index === -1 ? '' : escapeHtml(data[index][col('total')] + ' ' + data[index][col('currency')]),
  },
}];
`

export function invoiceInbox(): N8nWorkflow {
  const wf = new WorkflowBuilder({
    id: WORKFLOW_IDS.invoiceInbox,
    name: 'Invoice inbox to accounting with approval',
    tags: ['pack-finance'],
    settings: { errorWorkflow: ERROR_WORKFLOW_ID },
  })

  wf.add(
    sticky(
      'About this workflow',
      [-0.2, -2.4],
      `
## Invoice inbox to accounting
1. Every 5 minutes (or on demand) new mail in the *invoices* mailbox is fetched and flagged as seen.
2. The PDF attachments are handled one by one: Claude extracts vendor, number, dates, currency, totals and line items.
3. A Code node checks the arithmetic. Clean invoices wait for approval, the rest are flagged for review.
4. A row goes to the accounting sheet; the approver gets approve/reject links (one-time token).
5. A link opens a page with a button. Pressing the button records the decision in the sheet and confirms it in Slack.`,
      { width: 600, height: 300 },
      6,
    ),
  )

  const schedule = wf.add({
    name: 'Every 5 minutes',
    position: [0, 0],
    type: 'n8n-nodes-base.scheduleTrigger',
    typeVersion: 1.2,
    parameters: { rule: { interval: [{ field: 'minutes', minutesInterval: 5 }] } },
  })
  const checkNow = wf.add(webhook('Check inbox now', [0, 1], { path: 'invoice-inbox/check', respond: 'immediately', requireKey: true }))
  const settings = wf.add(
    settingsNode('Load settings', [1, 0.5], [
      { key: 'mailBaseUrl', env: 'MAIL_BASE_URL' },
      { key: 'mailFrom', env: 'MAIL_FROM' },
      { key: 'approverEmail', env: 'INVOICE_APPROVER_EMAIL' },
      { key: 'sheetsBaseUrl', env: 'SHEETS_BASE_URL' },
      { key: 'spreadsheetId', env: 'SHEETS_SPREADSHEET_ID' },
      { key: 'slackApiBaseUrl', env: 'SLACK_API_BASE_URL' },
      { key: 'financeChannel', env: 'SLACK_FINANCE_CHANNEL' },
      { key: 'webhookBaseUrl', env: 'N8N_WEBHOOK_URL' },
    ]),
  )
  const fetchMail = wf.add(
    http('Mail: fetch new invoices', [2, 0.5], {
      method: 'POST',
      url: `={{ ${S('mailBaseUrl')} }}/mailboxes/invoices/fetch`,
      credential: 'mail',
      jsonBody: '{ limit: 10 }',
    }),
  )
  const list = wf.add(code('List PDF attachments', [3, 0.5], LIST_ATTACHMENTS))
  // One invoice at a time: when a step fails, its retry repeats that step for this invoice only.
  const loop = wf.add({
    name: 'One invoice at a time',
    position: [4, 0.5],
    type: 'n8n-nodes-base.splitInBatches',
    typeVersion: 3,
    parameters: { batchSize: 1, options: {} },
  })
  const download = wf.add(
    http('Mail: download attachment', [5, 0.5], {
      method: 'GET',
      url: `={{ ${S('mailBaseUrl')} }}/messages/{{ $json.messageId }}/attachments/{{ $json.attachment.id }}`,
      credential: 'mail',
      responseFile: true,
      retry: true,
    }),
  )
  const readPdf = wf.add({
    name: 'Read PDF text',
    position: [6, 0.5],
    type: 'n8n-nodes-base.extractFromFile',
    typeVersion: 1,
    parameters: { operation: 'pdf', binaryPropertyName: 'data', options: {} },
  })
  const extract = addAiStep(wf, 'AI: extract invoice fields', [7, 0.5], {
    prompt: 'invoiceExtraction',
    inputs: { invoiceText: '$json.text' },
  })
  const validate = wf.add(code('Check totals and dates', [8.5, 0.5], VALIDATE, { perItem: true }))
  const token = wf.add({
    name: 'Generate approval token',
    position: [9.5, 0.5],
    type: 'n8n-nodes-base.crypto',
    typeVersion: 1,
    parameters: { action: 'generate', dataPropertyName: 'approvalToken', encodingType: 'hex', stringLength: 32 },
  })
  const logRow = wf.add(
    http('Sheets: add accounting row', [10.5, 0.5], {
      method: 'POST',
      url: `={{ ${S('sheetsBaseUrl')} }}/v4/spreadsheets/{{ ${S('spreadsheetId')} }}/values/{{ encodeURIComponent('Invoices!A:O') }}:append`,
      credential: 'sheets',
      query: { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' },
      jsonBody: `{ values: [[
        $json.receivedAt, $json.messageId, $json.invoice.vendor, $json.invoice.invoice_number, $json.invoice.issue_date,
        $json.invoice.due_date, $json.invoice.currency, $json.invoice.subtotal, $json.invoice.tax, $json.invoice.total,
        JSON.stringify($json.invoice.line_items), $json.status, $json.issues.join('; '),
        $json.status === 'pending_approval' ? $json.approvalToken : '', ''
      ]] }`,
    }),
  )
  const route = wf.add(
    ifNode('Ready for approval?', [11.5, 0.5], [
      { left: `={{ ${INVOICE}.status }}`, operator: { type: 'string', operation: 'equals' }, right: 'pending_approval' },
    ]),
  )
  const prepare = wf.add(
    code(
      'Write approval request',
      [12.5, 0],
      `
const item = ${INVOICE};
const inv = item.invoice;
const base = ${S('webhookBaseUrl')} + 'webhook/invoice-approval?invoice=' + encodeURIComponent(inv.invoice_number) + '&token=' + item.approvalToken;
const lines = (inv.line_items ?? []).map((l) => '- ' + l.description + ': ' + l.quantity + ' x ' + l.unit_price.toFixed(2) + ' = ' + l.amount.toFixed(2));
return {
  json: {
    ...item,
    approveUrl: base + '&decision=approve',
    rejectUrl: base + '&decision=reject',
    subject: 'Approve invoice ' + inv.invoice_number + ' from ' + inv.vendor + ' (' + inv.total.toFixed(2) + ' ' + inv.currency + ')',
    lines: lines.join('\\n'),
  },
};
`,
      { perItem: true },
    ),
  )
  const mailApprover = wf.add(
    http('Mail: send approval request', [13.5, 0], {
      method: 'POST',
      url: `={{ ${S('mailBaseUrl')} }}/send`,
      credential: 'mail',
      jsonBody: `{
        from: ${S('mailFrom')},
        to: ${S('approverEmail')},
        subject: $json.subject,
        text: 'Vendor: ' + $json.invoice.vendor + '\\nInvoice: ' + $json.invoice.invoice_number + '\\nDue: ' + $json.invoice.due_date +
          '\\nTotal: ' + $json.invoice.total.toFixed(2) + ' ' + $json.invoice.currency + '\\n\\n' + $json.lines +
          '\\n\\nApprove: ' + $json.approveUrl + '\\nReject: ' + $json.rejectUrl
      }`,
    }),
  )
  const flag = wf.add(
    http('Slack: invoice needs review', [12.5, 1.2], {
      method: 'POST',
      url: `={{ ${S('slackApiBaseUrl')} }}/chat.postMessage`,
      credential: 'slackBot',
      jsonBody: `{
        channel: ${S('financeChannel')},
        ${SLACK_NO_PREVIEWS},
        text: 'Invoice ' + ${slackEscape(`${INVOICE}.invoice.invoice_number ?? '(no number)'`)} +
          ' from ' + ${slackEscape(`${INVOICE}.invoice.vendor ?? 'unknown vendor'`)} +
          ' needs review: ' + ${slackEscape(`${INVOICE}.issues.join('; ')`)}
      }`,
    }),
  )

  // Approval branch: a second entry point in the same workflow.
  // Opening the link (GET) only shows a page, because mail scanners and chat previews open links too.
  // The button on that page sends the POST that decides.
  const opened = wf.add(webhook('Approval link opened', [0, 2.8], { path: 'invoice-approval', method: 'GET', respond: 'responseNode' }))
  const pressed = wf.add(webhook('Decision button pressed', [0, 3.8], { path: 'invoice-approval', method: 'POST', respond: 'responseNode' }))
  const approvalSettings = wf.add(
    settingsNode('Load approval settings', [1, 3.2], [
      { key: 'sheetsBaseUrl', env: 'SHEETS_BASE_URL' },
      { key: 'spreadsheetId', env: 'SHEETS_SPREADSHEET_ID' },
      { key: 'slackApiBaseUrl', env: 'SLACK_API_BASE_URL' },
      { key: 'financeChannel', env: 'SLACK_FINANCE_CHANNEL' },
    ]),
  )
  const readSheet = wf.add(
    http('Sheets: read invoices', [2, 3.2], {
      method: 'GET',
      url: `={{ ${A('sheetsBaseUrl')} }}/v4/spreadsheets/{{ ${A('spreadsheetId')} }}/values/{{ encodeURIComponent('Invoices!A:O') }}`,
      credential: 'sheets',
      retry: true,
    }),
  )
  const findRow = wf.add(code('Match link to invoice', [3, 3.2], FIND_ROW))
  const linkValid = wf.add(ifNode('Link valid?', [4, 3.2], [{ left: '={{ $json.found }}', operator: { type: 'boolean', operation: 'true' } }]))
  const decided = wf.add(
    ifNode('Button pressed?', [5, 2.8], [{ left: "={{ $('Decision button pressed').isExecuted }}", operator: { type: 'boolean', operation: 'true' } }]),
  )
  const ask = wf.add(
    respond('Show confirmation page', [6, 3.4], {
      code: 200,
      html: true,
      body: `=<!doctype html><html lang="en"><head><meta charset="utf-8"><title>{{ ${MATCH}.action }} invoice</title></head><body style="font-family:system-ui;margin:3rem"><h1>{{ ${MATCH}.action }} invoice {{ ${MATCH}.invoiceNumber }}?</h1><p>{{ ${MATCH}.vendor }}, {{ ${MATCH}.total }}</p><form method="post"><button style="font:inherit;padding:0.6rem 1.2rem">{{ ${MATCH}.action }} invoice</button></form></body></html>`,
    }),
  )
  const record = wf.add(
    http('Sheets: record decision', [6, 2.4], {
      method: 'PUT',
      url: `={{ ${A('sheetsBaseUrl')} }}/v4/spreadsheets/{{ ${A('spreadsheetId')} }}/values/{{ encodeURIComponent('Invoices!L' + $json.rowNumber + ':O' + $json.rowNumber) }}`,
      credential: 'sheets',
      query: { valueInputOption: 'RAW' },
      jsonBody: "{ values: [[$json.decision, '', '', $now.toISO()]] }",
    }),
  )
  const confirm = wf.add(
    http('Slack: confirm decision', [7, 2.4], {
      method: 'POST',
      url: `={{ ${A('slackApiBaseUrl')} }}/chat.postMessage`,
      credential: 'slackBot',
      jsonBody: `{ channel: ${A('financeChannel')}, ${SLACK_NO_PREVIEWS}, text: 'Invoice ' + ${MATCH}.invoiceNumber + ' (' + ${MATCH}.vendor + ', ' + ${MATCH}.total + ') was ' + ${MATCH}.decision + ' via the approval link.' }`,
    }),
  )
  const thanks = wf.add(
    respond('Show decision page', [8, 2.4], {
      code: 200,
      html: true,
      body: "=<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Invoice {{ $('Match link to invoice').first().json.decision }}</title></head><body style=\"font-family:system-ui;margin:3rem\"><h1>Invoice {{ $('Match link to invoice').first().json.invoiceNumber }} {{ $('Match link to invoice').first().json.decision }}</h1><p>The decision is recorded in the accounting sheet. You can close this tab.</p></body></html>",
    }),
  )
  const invalid = wf.add(
    respond('Show invalid link page', [5, 3.8], {
      code: 410,
      html: true,
      body: '=<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Link not valid</title></head><body style="font-family:system-ui;margin:3rem"><h1>This approval link is no longer valid</h1><p>It was already used, or the invoice is not waiting for approval.</p></body></html>',
    }),
  )

  wf.connect(schedule, settings)
  wf.connect(checkNow, settings)
  wf.chain(settings, fetchMail, list, loop)
  wf.connect(loop, download, { output: 1 })
  wf.chain(download, readPdf, extract, validate, token, logRow, route)
  wf.connect(route, prepare, { output: 0 })
  wf.connect(route, flag, { output: 1 })
  wf.chain(prepare, mailApprover, loop)
  wf.connect(flag, loop)

  wf.connect(opened, approvalSettings)
  wf.connect(pressed, approvalSettings)
  wf.chain(approvalSettings, readSheet, findRow, linkValid)
  wf.connect(linkValid, decided, { output: 0 })
  wf.connect(linkValid, invalid, { output: 1 })
  wf.connect(decided, record, { output: 0 })
  wf.connect(decided, ask, { output: 1 })
  wf.chain(record, confirm, thanks)

  return wf.build()
}
