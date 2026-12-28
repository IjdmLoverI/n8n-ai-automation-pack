// Inspector UI: plain browser JS, no build step. Renders /__inspector/api/* as tables and cards.

const SERVICE_LABELS = {
  crm: 'CRM',
  sheets: 'Sheets',
  slack: 'Slack',
  telegram: 'Telegram',
  meta: 'Meta Ads',
  mail: 'Mail',
  llm: 'LLM',
}

const state = { requests: [], snapshot: null, timer: null, seen: '', open: new Set() }
const $ = (selector) => document.querySelector(selector)

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') node.className = value
    else node.setAttribute(key, value === true ? '' : String(value))
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}

function pretty(value) {
  if (value === null || value === undefined) return '—'
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

function table(caption, headers, rows) {
  if (!rows.length) return el('p', { class: 'empty' }, `${caption}: nothing yet.`)
  // Wide tables scroll sideways on small screens; the wrapper is focusable so keyboard users can scroll it.
  return el(
    'div',
    { class: 'table-wrap', tabindex: '0', role: 'region', 'aria-label': caption },
    el(
      'table',
      {},
      el('caption', {}, caption),
      el('thead', {}, el('tr', {}, headers.map((h) => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, rows.map((row) => el('tr', {}, row.map((cell, i) => el('td', { 'data-label': headers[i] }, pretty(cell)))))),
    ),
  )
}

function renderCounts() {
  const counts = Object.fromEntries(Object.keys(SERVICE_LABELS).map((k) => [k, 0]))
  for (const r of state.requests) counts[r.service] = (counts[r.service] ?? 0) + 1
  $('#counts').replaceChildren(
    ...Object.entries(SERVICE_LABELS).map(([key, label]) =>
      el('li', {}, el('strong', {}, counts[key] ?? 0), el('span', {}, `${label} requests`)),
    ),
  )
}

function renderRequests() {
  const filter = $('#service-filter').value
  const list = state.requests.filter((r) => !filter || r.service === filter).slice().reverse()
  if (!list.length) {
    $('#requests').replaceChildren(el('p', { class: 'empty' }, 'No requests yet. Fire a workflow trigger to see traffic here.'))
    return
  }
  $('#requests').replaceChildren(
    ...list.slice(0, 300).map((r) =>
      el(
        'details',
        { class: 'request', 'data-seq': r.seq, open: state.open.has(r.seq) },
        el(
          'summary',
          {},
          el('span', { class: 'time' }, new Date(r.at).toLocaleTimeString()),
          el('span', { class: 'service-tag' }, SERVICE_LABELS[r.service] ?? r.service),
          el('span', { class: 'method' }, r.method),
          el('span', { class: 'path' }, r.path + (Object.keys(r.query).length ? `?${new URLSearchParams(r.query)}` : '')),
          el('span', { class: r.status >= 200 && r.status < 400 ? 'code-ok' : 'code-bad' }, r.status || 'reset'),
          r.fault ? el('span', { class: 'fault' }, r.fault) : null,
        ),
        el(
          'div',
          { class: 'request-body' },
          el('div', {}, el('h3', {}, 'Request body'), el('pre', {}, pretty(r.body))),
          el('div', {}, el('h3', {}, 'Response'), el('pre', {}, pretty(r.response))),
          el('div', {}, el('h3', {}, 'Headers (secrets redacted)'), el('pre', {}, pretty(r.headers))),
        ),
      ),
    ),
  )
}

function renderCrm(crm) {
  const contacts = crm.contacts.map((c) => [
    c.id,
    c.properties.email,
    [c.properties.firstname, c.properties.lastname].filter(Boolean).join(' '),
    c.properties.company,
    c.properties.ai_lead_score,
    c.properties.ai_intent,
    c.properties.hs_lead_status ?? c.properties.lifecyclestage,
  ])
  const deals = crm.deals.map((d) => [d.id, d.properties.dealname, d.properties.amount, d.properties.dealstage, d.associations?.contacts?.join(', ')])
  $('#panel-crm').replaceChildren(
    table('Contacts', ['ID', 'Email', 'Name', 'Company', 'AI score', 'AI intent', 'Status'], contacts),
    el('h2', {}, 'Deals'),
    table('Deals', ['ID', 'Name', 'Amount', 'Stage', 'Contacts'], deals),
  )
}

function renderSheets(sheets) {
  $('#panel-sheets').replaceChildren(
    ...Object.entries(sheets).map(([title, tab]) => el('div', {}, el('h2', {}, title), table(`${title} rows`, tab.headers, tab.rows))),
  )
}

/** Slack shows these three entities as characters, so the inspector does too. The value goes into textContent. */
const slackText = (text) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

function renderMessages(slack, telegram) {
  const channelNames = Object.fromEntries(Object.entries(slack.channels).map(([name, id]) => [id, name]))
  const slackCards = slack.messages.map((m) =>
    el(
      'article',
      { class: `message-card${m.thread_ts ? ' thread' : ''}` },
      el('p', { class: 'message-meta' }, `${channelNames[m.channel] ?? m.channel} · ${m.via}${m.thread_ts ? ` · reply in thread ${m.thread_ts}` : ''} · ts ${m.ts}`),
      el('p', { class: 'message-text' }, slackText(m.text)),
    ),
  )
  const telegramCards = telegram.messages.map((m) =>
    el(
      'article',
      { class: 'message-card' },
      el('p', { class: 'message-meta' }, `chat ${m.chat_id} · message ${m.message_id}${m.parse_mode ? ` · ${m.parse_mode}` : ''}`),
      el('p', { class: 'message-text' }, m.text),
    ),
  )
  $('#panel-messages').replaceChildren(
    el('h2', {}, 'Slack'),
    ...(slackCards.length ? slackCards : [el('p', { class: 'empty' }, 'No Slack messages yet.')]),
    el('h2', {}, 'Telegram'),
    ...(telegramCards.length ? telegramCards : [el('p', { class: 'empty' }, 'No Telegram messages yet.')]),
  )
}

function renderMail(mail) {
  $('#panel-mail').replaceChildren(
    el('h2', {}, 'Sent'),
    table('Sent mail', ['ID', 'To', 'Subject', 'Body'], mail.sent.map((m) => [m.id, m.to, m.subject, m.text])),
    el('h2', {}, 'Drafts'),
    table('Drafts', ['ID', 'To', 'Subject', 'Body'], mail.drafts.map((m) => [m.id, m.to, m.subject, m.text])),
    el('h2', {}, 'Inbox'),
    table(
      'Inbox',
      ['ID', 'Mailbox', 'From', 'Subject', 'Seen', 'Attachments'],
      mail.inbox.map((m) => [m.id, m.mailbox, m.from, m.subject, m.seen ? 'yes' : 'no', m.attachments.map((a) => a.filename).join(', ')]),
    ),
  )
}

function renderLlm(llm) {
  $('#panel-llm').replaceChildren(
    table(
      'LLM calls',
      ['Time', 'API', 'Model', 'Task', 'Output mode', 'Streamed'],
      llm.calls.map((c) => [new Date(c.at).toLocaleTimeString(), c.api, c.model, c.task, c.mode, c.stream ? 'yes' : 'no']),
    ),
  )
}

async function refresh() {
  try {
    const [requests, snapshot] = await Promise.all([
      fetch('/__inspector/api/requests').then((r) => r.json()),
      fetch('/__inspector/api/state').then((r) => r.json()),
    ])
    // Skip the redraw when nothing changed, so an opened request or a scrolled table stays as the user left it.
    const seen = JSON.stringify([requests, snapshot])
    if (seen !== state.seen) {
      state.seen = seen
      render(requests.requests, snapshot.services)
    }
    $('#status').textContent = `Updated ${new Date().toLocaleTimeString()} · ${state.requests.length} requests`
  } catch (error) {
    $('#status').textContent = `Could not load data: ${error.message}`
  }
}

function render(requests, snapshot) {
  state.requests = requests
  state.snapshot = snapshot
  renderCounts()
  renderRequests()
  renderCrm(state.snapshot.crm)
  renderSheets(state.snapshot.sheets)
  renderMessages(state.snapshot.slack, state.snapshot.telegram)
  renderMail(state.snapshot.mail)
  renderLlm(state.snapshot.llm)
}

function selectTab(tab, focus = true) {
  for (const other of document.querySelectorAll('[role="tab"]')) {
    const selected = other === tab
    other.setAttribute('aria-selected', String(selected))
    other.tabIndex = selected ? 0 : -1
    document.getElementById(other.getAttribute('aria-controls')).hidden = !selected
  }
  if (focus) tab.focus()
}

function setupTabs() {
  const tabs = [...document.querySelectorAll('[role="tab"]')]
  for (const tab of tabs) {
    tab.addEventListener('click', () => selectTab(tab))
    tab.addEventListener('keydown', (event) => {
      const index = tabs.indexOf(tab)
      const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key]
      if (next === undefined) return
      event.preventDefault()
      selectTab(tabs[(next + tabs.length) % tabs.length])
    })
  }
}

function schedule() {
  clearInterval(state.timer)
  if ($('#auto-refresh').checked) state.timer = setInterval(refresh, 3000)
}

setupTabs()
$('#requests').addEventListener('toggle', (event) => {
  const seq = Number(event.target.dataset.seq)
  if (event.target.open) state.open.add(seq)
  else state.open.delete(seq)
}, true)
$('#service-filter').addEventListener('change', renderRequests)
$('#auto-refresh').addEventListener('change', schedule)
$('#refresh').addEventListener('click', refresh)
$('#reset').addEventListener('click', async () => {
  await fetch('/__inspector/api/reset', { method: 'POST' })
  $('#status').textContent = 'Demo data reset.'
  await refresh()
})
const initialTab = new URLSearchParams(location.search).get('tab')
if (initialTab) {
  const tab = document.getElementById(`tab-${initialTab}`)
  if (tab) selectTab(tab, false)
}
schedule()
refresh()
