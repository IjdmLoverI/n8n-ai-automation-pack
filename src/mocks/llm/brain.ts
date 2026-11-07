import { summarizeAds, type AdsKpis } from './ads.ts'
import { extractInvoice } from './invoice.ts'
import { draftLeadReply, qualifyLead, type LeadInput, type LeadQualification } from './lead.ts'
import { draftSupportReply, triageTicket, type TicketInput, type Triage } from './support.ts'

/**
 * Picks a deterministic answer for a prompt. Prompts in this pack start their system message with
 * "Task: <name>" and wrap their inputs in XML-style tags, which real models handle well too.
 */

export interface BrainAnswer {
  task: string
  /** Objects are returned as JSON (or tool input); strings as plain text. */
  value: unknown
}

export function taggedBlock(text: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(text)
  return match?.[1]?.trim()
}

function taggedJson<T>(text: string, tag: string): T {
  const raw = taggedBlock(text, tag)
  if (!raw) return {} as T
  try {
    return JSON.parse(raw) as T
  } catch {
    return {} as T
  }
}

export function detectTask(text: string): string | undefined {
  return /^\s*#*\s*task:\s*([a-z][a-z ]*[a-z])/im.exec(text)?.[1]?.toLowerCase()
}

const TASKS: Record<string, (text: string) => unknown> = {
  'lead qualification': (text) => qualifyLead(taggedJson<LeadInput>(text, 'lead')),
  'lead reply': (text) =>
    draftLeadReply(taggedJson<LeadInput>(text, 'lead'), taggedJson<Partial<LeadQualification>>(text, 'qualification')),
  'invoice extraction': (text) => extractInvoice(taggedBlock(text, 'invoice_text') ?? ''),
  'support triage': (text) => triageTicket(taggedJson<TicketInput>(text, 'ticket')),
  'support reply': (text) => draftSupportReply(taggedJson<TicketInput>(text, 'ticket'), taggedJson<Partial<Triage>>(text, 'triage')),
  'ads summary': (text) => summarizeAds(taggedJson<AdsKpis>(text, 'kpis')),
}

export const KNOWN_TASKS = Object.keys(TASKS)

/**
 * n8n's Structured Output Parser appends LangChain format instructions with a JSON Schema whose only
 * property is "output". A real model follows them, so the mock wraps its answer the same way.
 */
export function followFormatInstructions(conversation: string, value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value
  const block = /"JSON Schema" instance[\s\S]*?```(?:json)?\s*([\s\S]*?)```/i.exec(conversation)?.[1]
  if (!block) return value
  try {
    const schema = JSON.parse(block) as { properties?: Record<string, unknown> }
    const keys = Object.keys(schema.properties ?? {})
    return keys.length === 1 && keys[0] === 'output' ? { output: value } : value
  } catch {
    return value
  }
}

export function think(system: string, conversation: string): BrainAnswer {
  const text = `${system}\n${conversation}`
  const task = detectTask(text)
  const handler = task ? TASKS[task] : undefined
  if (task && handler) {
    try {
      return { task, value: followFormatInstructions(conversation, handler(text)) }
    } catch (error) {
      return { task, value: `Demo LLM: the input for "${task}" is missing or malformed (${(error as Error).message}).` }
    }
  }
  if (/^\s*(say )?(ok|ping|hello)\b/i.test(conversation.trim())) return { task: 'ping', value: 'OK' }
  return {
    task: 'unknown',
    value: `Demo LLM: no deterministic rule matches this prompt (${conversation.length} characters). Start the system prompt with "Task: <name>"; known tasks: ${KNOWN_TASKS.join(', ')}.`,
  }
}
