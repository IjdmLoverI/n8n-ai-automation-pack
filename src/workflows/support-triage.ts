import { stableUuid, WorkflowBuilder, type N8nWorkflow, type NodeSpec } from '../builder/workflow.ts'
import { addAiStep, code, http, ifNode, respond, settingsNode, SLACK_NO_PREVIEWS, slackEscape, sticky, switchNode, webhook } from '../builder/nodes.ts'
import { ERROR_WORKFLOW_ID, WORKFLOW_IDS } from './ids.ts'

const S = (key: string) => `$('Load settings').first().json.settings.${key}`
const TICKET = "$('Load settings').first().json.ticket"
const TRIAGE = "$('AI: triage ticket').first().json.output"
const DRAFT = "$('AI: draft reply').first().json.output"
const PARENT_TS = "$('Slack: post ticket').first().json.ts"

const VALIDATE_TICKET = `
// Helpdesks and contact forms post tickets here. Keep only the fields the triage needs.
const body = $json.body ?? {};
const clean = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const ticket = {
  id: clean(body.id, 40) || 'T-' + $execution.id,
  subject: clean(body.subject, 200),
  body: clean(body.body ?? body.message, 8000),
  customer_name: clean(body.customer_name ?? body.name, 120),
  customer_email: clean(body.customer_email ?? body.email, 254).toLowerCase(),
  received_at: new Date().toISOString(),
};
const errors = [];
if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(ticket.customer_email)) errors.push('customer_email is missing or invalid');
if (!ticket.body) errors.push('body is required');
return [{ json: { valid: errors.length === 0, errors, ticket } }];
`

const APPROVE = 'Approve and send'

const APPROVAL_LINK = `
// The link opens the form of the Wait node below. n8n signs the URL, so it only works for this
// execution. Opening it (a link scanner does that too) decides nothing; submitting the form does.
const reviewUrl = $execution.resumeFormUrl;
const ticket = ${TICKET};
const draft = ${DRAFT};
const triage = ${TRIAGE};
const escapeHtml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
return [{
  json: {
    reviewUrl,
    formDescription: '<p>To: ' + escapeHtml(ticket.customer_email) + '<br>Subject: ' + escapeHtml(draft.subject) + '</p><p>' + escapeHtml(draft.body).replace(/\\r?\\n/g, '<br>') + '</p>',
    threadText: 'Draft reply (' + triage.language + '), not sent yet:\\n>>> ' + escapeHtml(draft.body) + '\\n\\nReview, then approve or reject: ' + reviewUrl,
  },
}];
`

function routeNode(name: string, position: [number, number], route: string, channelKey: string): NodeSpec {
  return {
    name,
    position,
    type: 'n8n-nodes-base.set',
    typeVersion: 3.4,
    parameters: {
      assignments: {
        assignments: [
          { id: stableUuid(`${name}:route`), name: 'route', value: route, type: 'string' },
          { id: stableUuid(`${name}:channel`), name: 'channel', value: `={{ ${S(channelKey)} }}`, type: 'string' },
        ],
      },
      includeOtherFields: true,
      options: {},
    },
  }
}

function threadNote(name: string, position: [number, number], text: string) {
  return http(name, position, {
    method: 'POST',
    url: `={{ ${S('slackApiBaseUrl')} }}/chat.postMessage`,
    credential: 'slackBot',
    jsonBody: `{ channel: $('Slack: post ticket').first().json.channel, thread_ts: ${PARENT_TS}, ${SLACK_NO_PREVIEWS}, text: ${text} }`,
  })
}

export function supportTriage(): N8nWorkflow {
  const wf = new WorkflowBuilder({
    id: WORKFLOW_IDS.supportTriage,
    name: 'Support triage with human approval',
    tags: ['pack-support'],
    settings: { errorWorkflow: ERROR_WORKFLOW_ID },
  })

  wf.add(
    sticky(
      'About this workflow',
      [-0.2, -2.6],
      `
## Support triage with human approval
1. The helpdesk posts a ticket. Claude classifies category, urgency, sentiment and language.
2. Claude drafts a reply in the customer's language, following the refund and shipping policy.
3. A Switch routes it: urgent tickets, billing, everything else, each to its own Slack channel.
4. The ticket goes to Slack, the draft into its thread with a link to a review form.
5. Nothing is emailed until a person approves. Rejected or expired drafts are noted in the thread.`,
      { width: 600, height: 300 },
      3,
    ),
  )

  const hook = wf.add(webhook('Helpdesk webhook', [0, 0], { path: 'support-ticket', respond: 'responseNode', requireKey: true }))
  const validate = wf.add(code('Validate ticket', [1, 0], VALIDATE_TICKET))
  const valid = wf.add(ifNode('Ticket is valid?', [2, 0], [{ left: '={{ $json.valid }}', operator: { type: 'boolean', operation: 'true' } }]))
  const accept = wf.add(
    respond('Accept ticket (202)', [3, -0.5], { code: 202, body: "={{ JSON.stringify({ status: 'accepted', ticket: $json.ticket.id }) }}" }),
  )
  const reject = wf.add(respond('Reject ticket (400)', [3, 0.7], { code: 400, body: "={{ JSON.stringify({ status: 'rejected', errors: $json.errors }) }}" }))
  const settings = wf.add(
    settingsNode('Load settings', [4, 0], [
      { key: 'slackApiBaseUrl', env: 'SLACK_API_BASE_URL' },
      { key: 'urgentChannel', env: 'SLACK_URGENT_CHANNEL' },
      { key: 'billingChannel', env: 'SLACK_BILLING_CHANNEL' },
      { key: 'supportChannel', env: 'SLACK_SUPPORT_CHANNEL' },
      { key: 'mailBaseUrl', env: 'MAIL_BASE_URL' },
      { key: 'mailFrom', env: 'MAIL_FROM' },
    ]),
  )
  const triage = addAiStep(wf, 'AI: triage ticket', [5, 0], {
    prompt: 'supportTriage',
    inputs: { ticket: 'JSON.stringify($json.ticket, null, 2)' },
  })
  const route = wf.add(
    switchNode(
      'Route ticket',
      [8, 0],
      [
        {
          output: 'urgent',
          when: [{ left: `={{ ['high', 'critical'].includes(${TRIAGE}.urgency) }}`, operator: { type: 'boolean', operation: 'true' } }],
        },
        { output: 'billing', when: [{ left: `={{ ${TRIAGE}.category }}`, operator: { type: 'string', operation: 'equals' }, right: 'billing' }] },
      ],
      'general',
    ),
  )
  const urgent = wf.add(routeNode('Route: urgent', [9, -0.8], 'urgent', 'urgentChannel'))
  const billing = wf.add(routeNode('Route: billing', [9, 0], 'billing', 'billingChannel'))
  const general = wf.add(routeNode('Route: general', [9, 0.8], 'general', 'supportChannel'))
  const draft = addAiStep(wf, 'AI: draft reply', [6.6, 0], {
    prompt: 'supportReply',
    inputs: { ticket: `JSON.stringify(${TICKET}, null, 2)`, triage: `JSON.stringify(${TRIAGE}, null, 2)` },
  })
  const post = wf.add(
    http('Slack: post ticket', [10, 0], {
      method: 'POST',
      url: `={{ ${S('slackApiBaseUrl')} }}/chat.postMessage`,
      credential: 'slackBot',
      jsonBody: `{
        channel: $json.channel,
        ${SLACK_NO_PREVIEWS},
        text: '*' + ${slackEscape(`${TICKET}.subject`)} + '* (' + ${slackEscape(`${TICKET}.id`)} + ')\\n' + ${slackEscape(`${TRIAGE}.summary`)} +
          '\\nCategory: ' + ${TRIAGE}.category + ' | Urgency: ' + ${TRIAGE}.urgency + ' | Sentiment: ' + ${TRIAGE}.sentiment +
          ' | Language: ' + ${TRIAGE}.language + '\\nFrom: ' + ${slackEscape(`${TICKET}.customer_name + ' <' + ${TICKET}.customer_email + '>'`)}
      }`,
    }),
  )
  const posted = wf.add(ifNode('Slack accepted?', [11, 0], [{ left: '={{ $json.ok }}', operator: { type: 'boolean', operation: 'true' } }]))
  const stop = wf.add({
    name: 'Stop: Slack rejected the message',
    position: [4, 4.4],
    type: 'n8n-nodes-base.stopAndError',
    typeVersion: 1,
    parameters: { errorMessage: "={{ 'Slack refused the message: ' + ($json.error ?? 'unknown error') }}" },
  })
  const link = wf.add(code('Build approval link', [1, 3.4], APPROVAL_LINK))
  const thread = wf.add(threadNote('Slack: post draft in thread', [2, 3.4], '$json.threadText'))
  const threadOk = wf.add(ifNode('Thread reply accepted?', [3, 3.4], [{ left: '={{ $json.ok }}', operator: { type: 'boolean', operation: 'true' } }]))
  const wait = wf.add({
    name: 'Wait for approval',
    position: [4, 3.4],
    type: 'n8n-nodes-base.wait',
    typeVersion: 1.1,
    webhookId: '',
    parameters: {
      resume: 'form',
      formTitle: `={{ 'Reply to ticket ' + ${TICKET}.id }}`,
      formDescription: "={{ $('Build approval link').first().json.formDescription }}",
      formFields: {
        values: [{ fieldLabel: 'Decision', fieldType: 'dropdown', requiredField: true, fieldOptions: { values: [{ option: APPROVE }, { option: 'Reject' }] } }],
      },
      responseMode: 'onReceived',
      limitWaitTime: true,
      limitType: 'afterTimeInterval',
      resumeAmount: 48,
      resumeUnit: 'hours',
      options: {
        appendAttribution: false,
        respondWithOptions: { values: { respondWith: 'text', formSubmittedText: 'Decision recorded. The result is posted in the Slack thread.' } },
      },
    },
  })
  const approved = wf.add(
    ifNode('Approved?', [5, 3.4], [{ left: "={{ $json.Decision ?? 'expired' }}", operator: { type: 'string', operation: 'equals' }, right: APPROVE }]),
  )
  const send = wf.add(
    http('Mail: send approved reply', [6, 2.8], {
      method: 'POST',
      url: `={{ ${S('mailBaseUrl')} }}/send`,
      credential: 'mail',
      jsonBody: `{ from: ${S('mailFrom')}, to: ${TICKET}.customer_email, subject: ${DRAFT}.subject, text: ${DRAFT}.body, inReplyTo: ${TICKET}.id }`,
    }),
  )
  const noteSent = wf.add(threadNote('Slack: note reply sent', [7, 2.8], `'Approved and sent to ' + ${slackEscape(`${TICKET}.customer_email`)} + '.'`))
  const noteHeld = wf.add(
    threadNote(
      'Slack: note reply not sent',
      [6, 4.2],
      "($json.Decision === 'Reject' ? 'Rejected by the reviewer' : 'No decision within 48 hours') + ': the draft was not sent. Please reply by hand.'",
    ),
  )

  wf.chain(hook, validate, valid)
  wf.connect(valid, accept, { output: 0 })
  wf.connect(valid, reject, { output: 1 })
  wf.chain(accept, settings, triage, draft, route)
  wf.connect(route, urgent, { output: 0 })
  wf.connect(route, billing, { output: 1 })
  wf.connect(route, general, { output: 2 })
  for (const branch of [urgent, billing, general]) wf.connect(branch, post)
  wf.chain(post, posted)
  wf.connect(posted, link, { output: 0 })
  wf.connect(posted, stop, { output: 1 })
  wf.chain(link, thread, threadOk)
  wf.connect(threadOk, wait, { output: 0 })
  wf.connect(threadOk, stop, { output: 1 })
  wf.chain(wait, approved)
  wf.connect(approved, send, { output: 0 })
  wf.connect(approved, noteHeld, { output: 1 })
  wf.chain(send, noteSent)

  return wf.build()
}
