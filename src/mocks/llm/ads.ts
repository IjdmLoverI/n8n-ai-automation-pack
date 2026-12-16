/** Deterministic narrative for the daily ads KPI report. */

export interface CampaignKpis {
  name: string
  spend: number
  revenue: number
  roas: number
  cpa: number | null
  ctr: number
  conversions: number
}

export interface AdsKpis {
  date: string
  currency?: string
  totals: CampaignKpis
  previous?: Partial<CampaignKpis>
  campaigns: CampaignKpis[]
}

export interface AdsSummary {
  headline: string
  highlights: string[]
  actions: string[]
}

function pct(now: number, before: number | undefined): string {
  if (!before) return 'no prior-day data'
  const change = ((now - before) / before) * 100
  return `${change >= 0 ? 'up' : 'down'} ${Math.abs(change).toFixed(1)}% vs prior day`
}

export function summarizeAds(kpis: AdsKpis): AdsSummary {
  const cur = kpis.currency ?? 'USD'
  const money = (n: number) => `${cur} ${n.toFixed(2)}`
  const { totals } = kpis
  const ranked = [...kpis.campaigns].sort((a, b) => b.roas - a.roas)
  const best = ranked[0]
  const worst = [...ranked].reverse().find((c) => c.spend >= totals.spend * 0.1)

  const highlights = [
    `Revenue ${money(totals.revenue)} on ${money(totals.spend)} spend, ROAS ${totals.roas.toFixed(2)} (${pct(totals.roas, kpis.previous?.roas)}).`,
    `${totals.conversions} purchases at ${totals.cpa === null ? 'n/a' : money(totals.cpa)} CPA; CTR ${totals.ctr.toFixed(2)}%.`,
  ]
  if (best) highlights.push(`Best campaign: ${best.name} with ROAS ${best.roas.toFixed(2)}.`)

  const actions: string[] = []
  if (worst && best && worst !== best && worst.roas < 1) {
    actions.push(`Move part of the ${worst.name} budget (ROAS ${worst.roas.toFixed(2)}) to ${best.name}.`)
  }
  const lowCtr = kpis.campaigns.find((c) => c.ctr < 1)
  if (lowCtr) actions.push(`Refresh creatives for ${lowCtr.name}: CTR is ${lowCtr.ctr.toFixed(2)}%.`)
  if (!actions.length) actions.push('No changes needed today; keep budgets as they are.')

  const trend = totals.roas >= 1 ? 'profitable' : 'below break-even'
  return { headline: `Ads on ${kpis.date}: ${trend} at ROAS ${totals.roas.toFixed(2)}`, highlights, actions }
}
