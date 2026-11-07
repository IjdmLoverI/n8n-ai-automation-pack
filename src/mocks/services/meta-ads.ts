import { bearerToken, json, Router } from '../http.ts'
import { now, type MockService } from '../service.ts'

/** Meta Marketing API insights subset: GET /{version}/act_{id}/insights with deterministic numbers. */

interface Campaign {
  id: string
  name: string
  /** Multipliers that give each campaign its own character. */
  scale: number
  ctr: number
  cvr: number
  aov: number
}

export const DEMO_CAMPAIGNS: Campaign[] = [
  { id: '238400001', name: 'Prospecting - Winter Bundle', scale: 1.6, ctr: 0.011, cvr: 0.021, aov: 64 },
  { id: '238400002', name: 'Retargeting - Cart Abandoners', scale: 0.6, ctr: 0.027, cvr: 0.062, aov: 71 },
  { id: '238400003', name: 'Lookalike - Newsletter Readers', scale: 1.1, ctr: 0.008, cvr: 0.009, aov: 48 },
  { id: '238400004', name: 'Catalog - Best Sellers', scale: 0.9, ctr: 0.016, cvr: 0.034, aov: 57 },
]

const DEFAULT_FIELDS = ['impressions', 'spend']

function hash(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function mulberry32(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export interface DayMetrics {
  impressions: number
  clicks: number
  spend: number
  purchases: number
  revenue: number
}

export function campaignDay(accountId: string, campaign: Campaign, date: string): DayMetrics {
  const rand = mulberry32(hash(`${accountId}|${campaign.id}|${date}`))
  const impressions = Math.round((9000 + rand() * 7000) * campaign.scale)
  const clicks = Math.round(impressions * campaign.ctr * (0.85 + rand() * 0.3))
  const spend = Math.round(clicks * (0.55 + rand() * 0.5) * 100) / 100
  const purchases = Math.round(clicks * campaign.cvr * (0.8 + rand() * 0.4))
  const revenue = Math.round(purchases * campaign.aov * (0.9 + rand() * 0.2) * 100) / 100
  return { impressions, clicks, spend, purchases, revenue }
}

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function daysBetween(since: string, until: string): string[] {
  const out: string[] = []
  const cursor = new Date(`${since}T00:00:00Z`)
  const end = new Date(`${until}T00:00:00Z`)
  while (cursor <= end && out.length < 93) {
    out.push(isoDay(cursor))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return out
}

function graphError(status: number, message: string, type: string, code: number) {
  return json(status, { error: { message, type, code, fbtrace_id: 'AdemoTraceId00' } })
}

function resolveRange(query: URLSearchParams): { since: string; until: string } | string {
  const rawRange = query.get('time_range')
  if (rawRange) {
    try {
      const parsed = JSON.parse(rawRange) as { since?: string; until?: string }
      if (!parsed.since || !parsed.until || !/^\d{4}-\d{2}-\d{2}$/.test(parsed.since) || !/^\d{4}-\d{2}-\d{2}$/.test(parsed.until)) {
        return 'time_range must have since and until as YYYY-MM-DD'
      }
      return { since: parsed.since, until: parsed.until }
    } catch {
      return 'time_range must be valid JSON'
    }
  }
  const today = new Date(`${isoDay(now())}T00:00:00Z`)
  const shift = (days: number) => {
    const d = new Date(today)
    d.setUTCDate(d.getUTCDate() - days)
    return isoDay(d)
  }
  switch (query.get('date_preset') ?? 'yesterday') {
    case 'today':
      return { since: shift(0), until: shift(0) }
    case 'yesterday':
      return { since: shift(1), until: shift(1) }
    case 'last_7d':
      return { since: shift(7), until: shift(1) }
    default:
      return 'Unsupported date_preset in the demo API (use today, yesterday, last_7d or time_range)'
  }
}

function sum(rows: DayMetrics[]): DayMetrics {
  return rows.reduce(
    (acc, r) => ({
      impressions: acc.impressions + r.impressions,
      clicks: acc.clicks + r.clicks,
      spend: Math.round((acc.spend + r.spend) * 100) / 100,
      purchases: acc.purchases + r.purchases,
      revenue: Math.round((acc.revenue + r.revenue) * 100) / 100,
    }),
    { impressions: 0, clicks: 0, spend: 0, purchases: 0, revenue: 0 },
  )
}

function toGraphRow(m: DayMetrics, fields: string[], extra: Record<string, string>): Record<string, unknown> {
  const all: Record<string, unknown> = {
    impressions: String(m.impressions),
    clicks: String(m.clicks),
    spend: m.spend.toFixed(2),
    ctr: m.impressions ? ((m.clicks / m.impressions) * 100).toFixed(6) : '0',
    cpc: m.clicks ? (m.spend / m.clicks).toFixed(6) : '0',
    actions: [
      { action_type: 'link_click', value: String(m.clicks) },
      { action_type: 'purchase', value: String(m.purchases) },
    ],
    action_values: [{ action_type: 'purchase', value: m.revenue.toFixed(2) }],
  }
  const row: Record<string, unknown> = {}
  for (const field of fields) {
    if (field in all) row[field] = all[field]
    else if (field in extra) row[field] = extra[field]
  }
  return { ...row, date_start: extra.date_start, date_stop: extra.date_stop }
}

export function createMetaAdsService(token: string, accountId: string): MockService {
  const router = new Router()

  router.get('/:version/:account/insights', (req) => {
    if (!/^v\d+\.\d+$/.test(req.params.version ?? '')) return graphError(400, 'Unknown path components', 'OAuthException', 2500)
    if (req.params.account !== `act_${accountId}`) {
      return graphError(400, `Unsupported get request. Object with ID '${req.params.account}' does not exist`, 'GraphMethodException', 100)
    }
    const range = resolveRange(req.query)
    if (typeof range === 'string') return graphError(400, `(#100) ${range}`, 'OAuthException', 100)
    const fields = (req.query.get('fields') ?? DEFAULT_FIELDS.join(','))
      .split(',')
      .map((f) => f.trim())
      .filter(Boolean)
    const level = req.query.get('level') ?? 'account'
    const daily = req.query.get('time_increment') === '1'
    const days = daysBetween(range.since, range.until)
    const buckets = daily ? days.map((d) => [d]) : [days]

    const data: Record<string, unknown>[] = []
    for (const bucket of buckets) {
      const period = { date_start: bucket[0] ?? range.since, date_stop: bucket.at(-1) ?? range.until }
      if (level === 'campaign') {
        for (const campaign of DEMO_CAMPAIGNS) {
          const metrics = sum(bucket.map((day) => campaignDay(accountId, campaign, day)))
          data.push(toGraphRow(metrics, fields, { ...period, campaign_id: campaign.id, campaign_name: campaign.name }))
        }
      } else {
        const metrics = sum(bucket.flatMap((day) => DEMO_CAMPAIGNS.map((c) => campaignDay(accountId, c, day))))
        data.push(toGraphRow(metrics, fields, { ...period, account_id: accountId, account_name: 'Larchmere Goods (demo)' }))
      }
    }
    return json(200, { data, paging: { cursors: { before: 'MAZDZD', after: 'MAZDZD' } } })
  })

  return {
    name: 'meta',
    prefix: '/meta',
    router,
    authorize: (req) => {
      const supplied = bearerToken(req.headers) ?? req.query.get('access_token') ?? undefined
      return supplied === token ? undefined : graphError(400, 'Invalid OAuth access token - Cannot parse access token', 'OAuthException', 190)
    },
    reset: () => undefined,
    snapshot: () => ({ accountId, campaigns: DEMO_CAMPAIGNS.map(({ id, name }) => ({ id, name })) }),
  }
}
