/** Deterministic stand-ins for the lead qualification and lead reply prompts. */

export interface LeadInput {
  name?: string
  email?: string
  company?: string
  message?: string
  budget?: string | number
  team_size?: string | number
  source?: string
}

export type LeadIntent = 'purchase' | 'pricing' | 'demo' | 'partnership' | 'support' | 'job' | 'spam' | 'other'

export interface LeadQualification {
  score: number
  intent: LeadIntent
  summary: string
  signals: string[]
}

const FREE_MAIL = /@(gmail|googlemail|yahoo|outlook|hotmail|live|icloud|proton(mail)?|aol|gmx|mail)\./i

const INTENT_RULES: { intent: LeadIntent; re: RegExp; base: number }[] = [
  { intent: 'spam', re: /\b(seo services?|backlinks?|guest posts?|crypto|casino|bitcoin|rank (your|you) (site|website)|loan offer)\b/i, base: 2 },
  { intent: 'job', re: /\b(job|position|vacanc(y|ies)|resume|cv|internship|hiring me)\b/i, base: 8 },
  { intent: 'support', re: /\b(my order|not working|broken|refund|can'?t log ?in|cancel my|damaged)\b/i, base: 15 },
  { intent: 'partnership', re: /\b(partner(ship)?|affiliate|reseller|collaborat\w*)\b/i, base: 38 },
  { intent: 'purchase', re: /\b(buy|purchase|quote|proposal|contract|order \d+|roll ?out|fit[- ]out|ready to)\b/i, base: 52 },
  { intent: 'demo', re: /\b(demo|walkthrough|trial|book a call|meeting)\b/i, base: 46 },
  { intent: 'pricing', re: /\b(prices?|pricing|costs?|how much|rates?|plans?)\b/i, base: 42 },
]

/** "$12,000", "12k", "EUR 8 500", "8000" -> number in the stated currency. */
export function parseBudget(raw: unknown): number | undefined {
  if (typeof raw === 'number') return raw
  if (typeof raw !== 'string') return undefined
  const match = /(\d[\d\s,.]*)\s*(k|thousand)?/i.exec(raw.replace(/[$€£]/g, ''))
  if (!match?.[1]) return undefined
  const value = Number(match[1].replace(/[\s,]/g, ''))
  if (!Number.isFinite(value)) return undefined
  return match[2] ? value * 1000 : value
}

function budgetFromMessage(message: string): number | undefined {
  const match = /(?:budget|around|about|up to)[^\d$€£]{0,12}([$€£]?\s?\d[\d,.]*\s?k?)/i.exec(message)
  return match?.[1] ? parseBudget(match[1]) : undefined
}

const TIMELINE_RE = /\b(asap|urgent(ly)?|this week|next week|this month|within \d+ (days|weeks)|by (monday|tuesday|wednesday|thursday|friday|the end of the month|end of month))\b/i

function clamp(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)))
}

function firstSentence(text: string, max = 120): string {
  const sentence = text.trim().split(/(?<=[.!?])\s+/)[0] ?? ''
  return sentence.length > max ? `${sentence.slice(0, max - 1).trimEnd()}…` : sentence
}

export function qualifyLead(lead: LeadInput): LeadQualification {
  const message = String(lead.message ?? '')
  const rule = INTENT_RULES.find((r) => r.re.test(message))
  const intent: LeadIntent = rule?.intent ?? 'other'
  let score = rule?.base ?? 24
  const signals: string[] = []

  if (intent === 'spam') {
    return { score: 2, intent, summary: 'Unsolicited marketing offer, not a customer enquiry.', signals: ['spam keywords'] }
  }

  const budget = parseBudget(lead.budget) ?? budgetFromMessage(message)
  if (budget !== undefined) {
    if (budget >= 20000) score += 25
    else if (budget >= 5000) score += 15
    else if (budget >= 1000) score += 5
    signals.push(`budget ~${Math.round(budget).toLocaleString('en-US')}`)
  }
  const timeline = TIMELINE_RE.exec(message)?.[0]
  if (timeline) {
    score += 12
    signals.push(`timeline: ${timeline.toLowerCase()}`)
  }
  const team = Number(lead.team_size ?? /(\d+)\s*(people|employees|staff|desks|seats)/i.exec(message)?.[1])
  if (Number.isFinite(team) && team > 0) {
    if (team >= 50) score += 10
    else if (team >= 10) score += 5
    signals.push(`team of ${team}`)
  }
  if (lead.email && !FREE_MAIL.test(lead.email)) {
    score += 8
    signals.push('business email domain')
  }
  if (lead.company) score += 3
  if (message.trim().length < 25) {
    score -= 10
    signals.push('very short message')
  }
  if (['support', 'job'].includes(intent)) score = Math.min(score, 25)

  const who = [lead.name?.trim() || 'Unknown contact', lead.company ? `(${lead.company})` : ''].filter(Boolean).join(' ')
  const facts = signals.filter((s) => s !== 'business email domain' && s !== 'very short message')
  const sentence = firstSentence(message) || 'no message'
  const ending = /[.!?…]$/.test(sentence) ? '' : '.'
  const summary = `${who}: ${sentence}${ending}${facts.length ? ` Key facts: ${facts.join(', ')}.` : ''}`
  return { score: clamp(score), intent, summary, signals }
}

export interface DraftEmail {
  subject: string
  body: string
}

const REPLY_LINES: Record<LeadIntent, string> = {
  purchase: 'Thanks for asking us for a quote. Our projects team is reviewing your request and will send a tailored proposal within one business day.',
  pricing: 'Thanks for your interest in our pricing. We will send you the current price list and a few package options shortly.',
  demo: 'Thanks for asking for a walkthrough. Our team will reply with two or three time slots for a short call.',
  partnership: 'Thanks for reaching out about working together. Our partnerships lead will review your note and get back to you this week.',
  support: 'Thanks for getting in touch. It sounds like this is about an existing order, so we have passed it to our support team, who will reply directly.',
  job: 'Thanks for your interest in joining us. Please send your CV and a short note to careers@larchmere-goods.test.',
  spam: 'Thanks for your message.',
  other: 'Thanks for your message. A member of our team will get back to you within one business day.',
}

export function draftLeadReply(lead: LeadInput, qualification: Partial<LeadQualification>): DraftEmail {
  const first = (lead.name ?? '').trim().split(/\s+/)[0] || 'there'
  const intent = (qualification.intent ?? 'other') as LeadIntent
  const ask =
    intent === 'purchase' || intent === 'pricing'
      ? '\n\nTo make the proposal accurate, could you confirm the number of workstations and your preferred delivery date?'
      : ''
  return {
    subject: intent === 'purchase' ? 'Your quote request at Larchmere Goods' : 'Thanks for contacting Larchmere Goods',
    body: `Hi ${first},\n\n${REPLY_LINES[intent] ?? REPLY_LINES.other}${ask}\n\nBest regards,\nMira Holt\nLarchmere Goods (demo)`,
  }
}
