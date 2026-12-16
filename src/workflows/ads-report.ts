import { addAiStep, code, http, settingsNode, sticky, telegram, webhook } from '../builder/nodes.ts'
import { WorkflowBuilder, type N8nWorkflow } from '../builder/workflow.ts'
import { ERROR_WORKFLOW_ID, WORKFLOW_IDS } from './ids.ts'

const S = (key: string) => `$('Load settings').first().json.settings.${key}`
const KPIS = "$('Compute KPIs').first().json"

const PICK_DATE = `
// Scheduled runs report on yesterday. A manual run can pass {"date": "YYYY-MM-DD"} to backfill.
const requested = $json.body?.date;
if (requested !== undefined && !/^\\d{4}-\\d{2}-\\d{2}$/.test(requested)) {
  throw new Error('date must be YYYY-MM-DD, got ' + JSON.stringify(requested));
}
const day = requested ? DateTime.fromISO(requested, { zone: 'utc' }) : $now.setZone('utc').startOf('day').minus({ days: 1 });
return [{ json: { date: day.toISODate(), previousDate: day.minus({ days: 1 }).toISODate() } }];
`

const COMPUTE_KPIS = `
// Graph API numbers arrive as strings; purchases live in the actions arrays.
const action = (list, type) => Number((list ?? []).find((a) => a.action_type === type)?.value ?? 0);
const round = (n, digits = 2) => Math.round(n * 10 ** digits) / 10 ** digits;
const kpis = (name, row) => {
  const spend = Number(row.spend ?? 0);
  const impressions = Number(row.impressions ?? 0);
  const clicks = Number(row.clicks ?? 0);
  const conversions = action(row.actions, 'purchase');
  const revenue = action(row.action_values, 'purchase');
  return {
    name,
    spend: round(spend),
    impressions,
    clicks,
    conversions,
    revenue: round(revenue),
    ctr: impressions ? round((clicks / impressions) * 100) : 0,
    cpc: clicks ? round(spend / clicks) : null,
    cpa: conversions ? round(spend / conversions) : null,
    roas: spend ? round(revenue / spend) : 0,
  };
};

const campaigns = ($('Meta: campaign insights').first().json.data ?? []).map((row) => kpis(row.campaign_name, row));
if (campaigns.length === 0) throw new Error('Meta returned no campaign rows for ' + $('Pick report date').first().json.date);
const sum = (key) => campaigns.reduce((total, c) => total + c[key], 0);
const totals = kpis('All campaigns', {
  spend: sum('spend'),
  impressions: sum('impressions'),
  clicks: sum('clicks'),
  actions: [{ action_type: 'purchase', value: sum('conversions') }],
  action_values: [{ action_type: 'purchase', value: sum('revenue') }],
});
const prior = $json.data?.[0];
return [{
  json: {
    date: $('Pick report date').first().json.date,
    currency: 'USD',
    totals,
    previous: prior ? kpis('Prior day', prior) : null,
    campaigns,
  },
}];
`

const FORMAT = `
const k = ${KPIS};
const ai = $json.output;
const esc = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const money = (n) => (n === null ? 'n/a' : k.currency + ' ' + n.toFixed(2));
const rows = k.campaigns
  .map((c) => '- ' + c.name + ': spend ' + money(c.spend) + ', ROAS ' + c.roas.toFixed(2) + ', CPA ' + money(c.cpa) + ', CTR ' + c.ctr.toFixed(2) + '%')
  .join('\\n');

const telegram = [
  '<b>' + esc(ai.headline) + '</b>',
  '',
  ...ai.highlights.map((h) => '- ' + esc(h)),
  '',
  '<b>Next steps</b>',
  ...ai.actions.map((a) => '- ' + esc(a)),
].join('\\n');

const email = [
  ai.headline,
  '',
  'Highlights',
  ...ai.highlights.map((h) => '- ' + h),
  '',
  'Next steps',
  ...ai.actions.map((a) => '- ' + a),
  '',
  'Campaigns on ' + k.date,
  rows,
].join('\\n');

return [{ json: { telegram, email, subject: 'Ads report ' + k.date + ': ROAS ' + k.totals.roas.toFixed(2) + ', spend ' + money(k.totals.spend) } }];
`

function insightsQuery(level: 'campaign' | 'account', dateExpression: string): Record<string, string> {
  return {
    level,
    fields: level === 'campaign' ? 'campaign_id,campaign_name,impressions,clicks,spend,actions,action_values' : 'impressions,clicks,spend,actions,action_values',
    time_range: `={{ JSON.stringify({ since: ${dateExpression}, until: ${dateExpression} }) }}`,
  }
}

export function adsReport(): N8nWorkflow {
  const wf = new WorkflowBuilder({
    id: WORKFLOW_IDS.adsReport,
    name: 'Daily Meta Ads report with AI summary',
    tags: ['pack-marketing'],
    settings: { errorWorkflow: ERROR_WORKFLOW_ID },
  })

  wf.add(
    sticky(
      'About this workflow',
      [-0.2, -2.2],
      `
## Daily Meta Ads report
1. Every morning at 07:30 (or on demand with an optional date) it pulls yesterday's campaign insights and the prior day's totals.
2. A Code node computes spend, CTR, CPC, CPA, revenue and ROAS per campaign and overall.
3. Claude writes a short note: headline, highlights and next steps, using only those numbers.
4. The note goes to Telegram and email, and the day's totals are logged to Sheets.`,
      { width: 600, height: 260 },
      5,
    ),
  )

  const schedule = wf.add({
    name: 'Every day at 07:30',
    position: [0, 0],
    type: 'n8n-nodes-base.scheduleTrigger',
    typeVersion: 1.2,
    parameters: { rule: { interval: [{ field: 'cronExpression', expression: '30 7 * * *' }] } },
  })
  const runNow = wf.add(webhook('Run report now', [0, 1], { path: 'ads-report/run', respond: 'lastNode' }))
  const pickDate = wf.add(code('Pick report date', [1, 0.5], PICK_DATE))
  const settings = wf.add(
    settingsNode('Load settings', [2, 0.5], [
      { key: 'graphBaseUrl', env: 'META_GRAPH_BASE_URL' },
      { key: 'apiVersion', env: 'META_API_VERSION' },
      { key: 'adAccountId', env: 'META_AD_ACCOUNT_ID' },
      { key: 'telegramChatId', env: 'TELEGRAM_CHAT_ID' },
      { key: 'mailBaseUrl', env: 'MAIL_BASE_URL' },
      { key: 'mailFrom', env: 'MAIL_FROM' },
      { key: 'reportEmail', env: 'ADS_REPORT_EMAIL' },
      { key: 'sheetsBaseUrl', env: 'SHEETS_BASE_URL' },
      { key: 'spreadsheetId', env: 'SHEETS_SPREADSHEET_ID' },
    ]),
  )
  const insightsUrl = `={{ ${S('graphBaseUrl')} }}/{{ ${S('apiVersion')} }}/act_{{ ${S('adAccountId')} }}/insights`
  const campaigns = wf.add(
    http('Meta: campaign insights', [3, 0.5], {
      method: 'GET',
      url: insightsUrl,
      credential: 'meta',
      query: insightsQuery('campaign', "$('Pick report date').first().json.date"),
      retry: true,
    }),
  )
  const prior = wf.add(
    http('Meta: prior-day totals', [4, 0.5], {
      method: 'GET',
      url: insightsUrl,
      credential: 'meta',
      query: insightsQuery('account', "$('Pick report date').first().json.previousDate"),
      retry: true,
    }),
  )
  const compute = wf.add(code('Compute KPIs', [5, 0.5], COMPUTE_KPIS))
  const summary = addAiStep(wf, 'AI: write summary', [6, 0.5], {
    prompt: 'adsSummary',
    inputs: { kpis: 'JSON.stringify($json, null, 2)' },
  })
  const format = wf.add(code('Format messages', [7.5, 0.5], FORMAT))
  const tg = wf.add(telegram('Telegram: send report', [8.5, 0.5], { chatId: `={{ ${S('telegramChatId')} }}`, text: '={{ $json.telegram }}' }))
  const mail = wf.add(
    http('Mail: send report', [9.5, 0.5], {
      method: 'POST',
      url: `={{ ${S('mailBaseUrl')} }}/send`,
      credential: 'mail',
      jsonBody: `{ from: ${S('mailFrom')}, to: ${S('reportEmail')}, subject: $('Format messages').first().json.subject, text: $('Format messages').first().json.email }`,
    }),
  )
  const log = wf.add(
    http('Sheets: log daily KPIs', [10.5, 0.5], {
      method: 'POST',
      url: `={{ ${S('sheetsBaseUrl')} }}/v4/spreadsheets/{{ ${S('spreadsheetId')} }}/values/{{ encodeURIComponent('AdsDaily!A:K') }}:append`,
      credential: 'sheets',
      query: { valueInputOption: 'USER_ENTERED', insertDataOption: 'INSERT_ROWS' },
      jsonBody: `{ values: [[
        ${KPIS}.date, ${KPIS}.totals.spend, ${KPIS}.totals.impressions, ${KPIS}.totals.clicks, ${KPIS}.totals.ctr,
        ${KPIS}.totals.cpc, ${KPIS}.totals.conversions, ${KPIS}.totals.cpa, ${KPIS}.totals.revenue, ${KPIS}.totals.roas,
        $('AI: write summary').first().json.output.headline
      ]] }`,
    }),
  )
  const result = wf.add(
    code(
      'Report result',
      [11.5, 0.5],
      `
const k = ${KPIS};
return [{ json: { date: k.date, headline: $('AI: write summary').first().json.output.headline, totals: k.totals } }];
`,
    ),
  )

  wf.connect(schedule, pickDate)
  wf.connect(runNow, pickDate)
  wf.chain(pickDate, settings, campaigns, prior, compute, summary, format, tg, mail, log, result)
  return wf.build()
}
