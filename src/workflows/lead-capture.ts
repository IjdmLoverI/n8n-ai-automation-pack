import { addAiStep, code, http, ifNode, respond, settingsNode, sticky, telegram, webhook } from '../builder/nodes.ts'
import { stableUuid, WorkflowBuilder, type N8nWorkflow } from '../builder/workflow.ts'
import { ERROR_WORKFLOW_ID, WORKFLOW_IDS } from './ids.ts'

const S = (key: string) => `$('Load settings').first().json.settings.${key}`
const LEAD = "$('Score and route').first().json"

const VALIDATE_WEBHOOK = `
// Website forms post JSON here. Keep only known fields, trimmed and size-limited.
const body = $json.body ?? {};
const clean = (value, max = 500) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const email = clean(body.email, 254).toLowerCase();
const lead = {
  name: clean(body.name, 120),
  email,
  company: clean(body.company, 160),
  phone: clean(body.phone, 40),
  message: clean(body.message, 4000),
  budget: clean(body.budget === undefined ? '' : String(body.budget), 40),
  source: clean(body.source, 40) || 'website',
  // Hidden "website" field: people leave it empty, form bots fill it in.
  honeypot: clean(body.website, 200) !== '',
  received_at: new Date().toISOString(),
};

const errors = [];
if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) errors.push('email is missing or invalid');
if (!lead.name) errors.push('name is required');
if (!lead.message) errors.push('message is required');

return [{ json: { valid: errors.length === 0, errors, lead } }];
`

const SCORE_AND_ROUTE = `
const { lead, settings } = $('Load settings').first().json;
const ai = $json.output;
const [firstname, ...rest] = lead.name.split(/\\s+/);
const isSpam = ai.intent === 'spam' || lead.honeypot === true;
const isHot = !isSpam && ai.score >= settings.hotLeadScore;

// "$25,000", "25 000", "12k" and "1.5 million" name one amount. A range ("5,000-10,000"), several
// numbers or an unknown unit ("10kUSD") do not, so the deal gets no amount.
const parseBudget = (text) => {
  const found = [...text.matchAll(/(?:\\d{1,3}([., '])\\d{3}(?:\\1\\d{3})*|\\d+)(?:[.,]\\d{1,2})?(?!\\d)/g)];
  if (found.length !== 1) return undefined;
  const [number] = found[0];
  const [, attached, separate] = /^(?:([a-z]+)|\\s+(k|m|thousand|million)\\b)?/i.exec(text.slice(found[0].index + number.length));
  const factor = { '': 1, k: 1e3, thousand: 1e3, m: 1e6, million: 1e6 }[(attached ?? separate ?? '').toLowerCase()];
  const decimals = /[.,](\\d{1,2})$/.exec(number)?.[1] ?? '';
  const whole = number.slice(0, decimals ? -decimals.length - 1 : undefined).replace(/\\D/g, '');
  const amount = Math.round(Number(whole + '.' + (decimals || '0')) * (factor ?? 0) * 100) / 100;
  return amount > 0 ? amount : undefined;
};

const escapeHtml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const who = escapeHtml(lead.company ? lead.name + ' (' + lead.company + ')' : lead.name);
const summary = escapeHtml(ai.summary);

return [{
  json: {
    lead,
    qualification: ai,
    isSpam,
    isHot,
    status: isSpam ? 'spam' : isHot ? 'hot' : 'nurture',
    crmProperties: {
      email: lead.email,
      firstname,
      lastname: rest.join(' '),
      company: lead.company,
      phone: lead.phone,
      lead_source: lead.source,
      ai_lead_score: ai.score,
      ai_intent: ai.intent,
      ai_summary: ai.summary,
      hs_lead_status: isHot ? 'OPEN' : 'NEW',
    },
    deal: {
      dealname: (lead.company || lead.name) + ' - inbound enquiry',
      amount: parseBudget(lead.budget),
      pipeline: 'default',
      dealstage: 'appointmentscheduled',
    },
    alerts: {
      slack: {
        unfurl_links: false,
        unfurl_media: false,
        text: 'Hot lead (' + ai.score + '/100): ' + who,
        blocks: [
          { type: 'section', text: { type: 'mrkdwn', text: '*Hot lead* - score *' + ai.score + '/100*, intent _' + ai.intent + '_\\n*' + who + '*\\n' + summary } },
          { type: 'context', elements: [{ type: 'mrkdwn', text: escapeHtml(lead.email + ' - source: ' + lead.source) }] },
        ],
      },
      telegram: '<b>Hot lead</b> - score ' + ai.score + '/100\\n<b>' + who + '</b>\\n' + summary + '\\n' + escapeHtml(lead.email),
    },
  },
}];
`

const RECOVER_ID = `
// Two submissions of the same email can race past the search. HubSpot then answers 409 with
// "Contact already exists. Existing ID: 123"; update that contact instead of failing.
const details = JSON.stringify($json);
const id = /Existing ID: (\\d+)/.exec(details)?.[1];
if (!id) {
  throw new Error('CRM rejected the new contact: ' + details.slice(0, 400));
}
return [{ json: { contactId: id } }];
`

const NORMALIZE_FORM = `
// The hosted n8n form uses its field labels as keys.
const field = (label) => (typeof $json[label] === 'string' ? $json[label].trim() : '');
return [{
  json: {
    lead: {
      name: field('Name'),
      email: field('Work email').toLowerCase(),
      company: field('Company'),
      phone: '',
      message: field('What do you need?'),
      budget: field('Budget (optional)'),
      source: 'hosted-form',
      honeypot: false,
      received_at: new Date().toISOString(),
    },
  },
}];
`

function sheetsRow(status: string) {
  return `{ values: [[
    ${LEAD}.lead.received_at,
    ${LEAD}.lead.name,
    ${LEAD}.lead.email,
    ${LEAD}.lead.company,
    ${LEAD}.lead.source,
    ${LEAD}.qualification.score,
    ${LEAD}.qualification.intent,
    ${LEAD}.qualification.summary,
    ${status === 'spam' ? "''" : "$('Remember contact id').first().json.contactId"},
    ${LEAD}.status,
    $execution.id
  ]] }`
}

const SHEETS_APPEND_URL = `={{ ${S('sheetsBaseUrl')} }}/v4/spreadsheets/{{ ${S('spreadsheetId')} }}/values/{{ encodeURIComponent('Leads!A:K') }}:append`

export function leadCapture(): N8nWorkflow {
  const wf = new WorkflowBuilder({
    id: WORKFLOW_IDS.leadCapture,
    name: 'Lead capture with AI qualification',
    tags: ['pack-sales'],
    settings: { errorWorkflow: ERROR_WORKFLOW_ID },
  })

  wf.add(
    sticky(
      'About this workflow',
      [-0.2, -2.2],
      `
## Lead capture with AI qualification
1. A website form (webhook) or the hosted n8n form sends a lead.
2. Claude scores it (0-100), names the intent and writes a summary as strict JSON.
3. The CRM contact is created or updated, deduplicated by email.
4. Hot leads get a deal, a Slack alert and a Telegram alert.
5. Every lead is logged to Sheets; real leads get a drafted reply in the mailbox.

Endpoints and tokens live in **Load settings** and the *Pack -* credentials.`,
      { width: 560, height: 300 },
      4,
    ),
  )

  const hook = wf.add(webhook('Website form webhook', [0, 0], { path: 'lead-capture', respond: 'responseNode' }))
  const validate = wf.add(code('Validate lead', [1, 0], VALIDATE_WEBHOOK))
  const valid = wf.add(ifNode('Lead is valid?', [2, 0], [{ left: '={{ $json.valid }}', operator: { type: 'boolean', operation: 'true' } }]))
  const accept = wf.add(
    respond('Accept lead (202)', [3, -0.5], { code: 202, body: "={{ JSON.stringify({ status: 'accepted', email: $json.lead.email }) }}" }),
  )
  const reject = wf.add(
    respond('Reject lead (400)', [3, 0.7], { code: 400, body: "={{ JSON.stringify({ status: 'rejected', errors: $json.errors }) }}" }),
  )

  const form = wf.add({
    name: 'Hosted lead form',
    position: [0, 2],
    type: 'n8n-nodes-base.formTrigger',
    typeVersion: 2.3,
    webhookId: '',
    parameters: {
      formTitle: 'Talk to Larchmere Goods (demo)',
      formDescription: 'Tell us about your office project and we will get back to you within one business day.',
      formFields: {
        values: [
          { fieldLabel: 'Name', requiredField: true },
          { fieldLabel: 'Work email', fieldType: 'email', requiredField: true },
          { fieldLabel: 'Company' },
          { fieldLabel: 'What do you need?', fieldType: 'textarea', requiredField: true },
          { fieldLabel: 'Budget (optional)' },
        ],
      },
      options: {
        path: 'lead-form',
        appendAttribution: false,
        respondWithOptions: { values: { respondWith: 'text', formSubmittedText: 'Thanks! We will reply within one business day.' } },
      },
    },
  })
  const normalizeForm = wf.add(code('Normalize form lead', [1, 2], NORMALIZE_FORM))

  const settings = wf.add(
    settingsNode('Load settings', [4, 0], [
      { key: 'crmBaseUrl', env: 'CRM_BASE_URL' },
      { key: 'sheetsBaseUrl', env: 'SHEETS_BASE_URL' },
      { key: 'spreadsheetId', env: 'SHEETS_SPREADSHEET_ID' },
      { key: 'slackWebhookUrl', env: 'SLACK_WEBHOOK_URL' },
      { key: 'telegramChatId', env: 'TELEGRAM_CHAT_ID' },
      { key: 'mailBaseUrl', env: 'MAIL_BASE_URL' },
      { key: 'mailFrom', env: 'MAIL_FROM' },
      { key: 'hotLeadScore', env: 'HOT_LEAD_SCORE', number: true },
    ]),
  )

  const qualify = addAiStep(wf, 'AI: qualify lead', [5, 0], {
    prompt: 'leadQualification',
    inputs: { lead: 'JSON.stringify($json.lead, null, 2)' },
  })
  const score = wf.add(code('Score and route', [6.5, 0], SCORE_AND_ROUTE))
  const spam = wf.add(ifNode('Spam?', [7.5, 0], [{ left: '={{ $json.isSpam }}', operator: { type: 'boolean', operation: 'true' } }]))
  const logSpam = wf.add(
    http('Sheets: log spam', [8.5, 1.4], {
      method: 'POST',
      url: SHEETS_APPEND_URL,
      credential: 'sheets',
      query: { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' },
      jsonBody: sheetsRow('spam'),
    }),
  )

  const crmBase = `={{ ${S('crmBaseUrl')} }}/crm/v3/objects`
  const search = wf.add(
    http('CRM: find contact by email', [8.5, 0], {
      method: 'POST',
      url: `${crmBase}/contacts/search`,
      credential: 'crm',
      jsonBody: `{ filterGroups: [{ filters: [{ propertyName: 'email', operator: 'EQ', value: $json.lead.email }] }], properties: ['email', 'firstname', 'lastname'], limit: 1 }`,
      retry: true,
    }),
  )
  const exists = wf.add(ifNode('Contact exists?', [9.5, 0], [{ left: '={{ $json.total }}', operator: { type: 'number', operation: 'gt' }, right: 0 }]))
  const update = wf.add(
    http('CRM: update contact', [10.5, -0.6], {
      method: 'PATCH',
      url: `${crmBase}/contacts/{{ $json.results[0].id }}`,
      credential: 'crm',
      jsonBody: `{ properties: ${LEAD}.crmProperties }`,
    }),
  )
  const create = wf.add(
    http('CRM: create contact', [10.5, 0.6], {
      method: 'POST',
      url: `${crmBase}/contacts`,
      credential: 'crm',
      jsonBody: `{ properties: ${LEAD}.crmProperties }`,
      onError: 'continueErrorOutput',
    }),
  )
  const recover = wf.add(code('Recover id after conflict', [11.5, 1.4], RECOVER_ID))
  const updateAfterConflict = wf.add(
    http('CRM: update existing contact', [12.5, 1.4], {
      method: 'PATCH',
      url: `${crmBase}/contacts/{{ $json.contactId }}`,
      credential: 'crm',
      jsonBody: `{ properties: ${LEAD}.crmProperties }`,
    }),
  )

  // Later nodes read the id from here, not from "Hot lead?": a node wired to one branch of an IF
  // sees that branch's output when it references the IF, which is empty for the other branch.
  const remember = wf.add({
    name: 'Remember contact id',
    position: [2, 4.6],
    type: 'n8n-nodes-base.set',
    typeVersion: 3.4,
    parameters: {
      assignments: { assignments: [{ id: stableUuid('lead:contactId'), name: 'contactId', value: '={{ $json.id }}', type: 'string' }] },
      options: {},
    },
  })
  const hot = wf.add(ifNode('Hot lead?', [3, 4.6], [{ left: `={{ ${LEAD}.isHot }}`, operator: { type: 'boolean', operation: 'true' } }]))
  const deal = wf.add(
    http('CRM: create deal', [4, 3.8], {
      method: 'POST',
      url: `${crmBase}/deals`,
      credential: 'crm',
      jsonBody: `{ properties: ${LEAD}.deal, associations: [{ to: { id: $json.contactId }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 3 }] }] }`,
    }),
  )
  const slack = wf.add(
    http('Slack: hot lead alert', [5, 3.8], {
      method: 'POST',
      url: `={{ ${S('slackWebhookUrl')} }}`,
      jsonBody: `${LEAD}.alerts.slack`,
    }),
  )
  const tg = wf.add(telegram('Telegram: hot lead alert', [6, 3.8], { chatId: `={{ ${S('telegramChatId')} }}`, text: `={{ ${LEAD}.alerts.telegram }}` }))
  const logLead = wf.add(
    http('Sheets: log lead', [7, 4.6], {
      method: 'POST',
      url: SHEETS_APPEND_URL,
      credential: 'sheets',
      query: { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' },
      jsonBody: sheetsRow('lead'),
    }),
  )
  const draft = addAiStep(wf, 'AI: draft reply', [8, 4.6], {
    prompt: 'leadReply',
    inputs: {
      lead: `JSON.stringify(${LEAD}.lead, null, 2)`,
      qualification: `JSON.stringify(${LEAD}.qualification, null, 2)`,
    },
  })
  const saveDraft = wf.add(
    http('Mail: save reply draft', [9.5, 4.6], {
      method: 'POST',
      url: `={{ ${S('mailBaseUrl')} }}/drafts`,
      credential: 'mail',
      jsonBody: `{ from: ${S('mailFrom')}, to: ${LEAD}.lead.email, subject: $json.output.subject, text: $json.output.body }`,
    }),
  )

  wf.chain(hook, validate, valid)
  wf.connect(valid, accept, { output: 0 })
  wf.connect(valid, reject, { output: 1 })
  wf.chain(accept, settings)
  wf.chain(form, normalizeForm, settings)
  wf.chain(settings, qualify, score, spam)
  wf.connect(spam, logSpam, { output: 0 })
  wf.connect(spam, search, { output: 1 })
  wf.chain(search, exists)
  wf.connect(exists, update, { output: 0 })
  wf.connect(exists, create, { output: 1 })
  wf.connect(create, remember, { output: 0 })
  wf.connect(create, recover, { output: 1 })
  wf.chain(recover, updateAfterConflict, remember)
  wf.connect(update, remember)
  wf.connect(remember, hot)
  wf.connect(hot, deal, { output: 0 })
  wf.connect(hot, logLead, { output: 1 })
  wf.chain(deal, slack, tg, logLead, draft, saveDraft)

  return wf.build()
}
