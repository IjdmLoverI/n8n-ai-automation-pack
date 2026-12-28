import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CREDENTIALS } from '../../src/builder/credentials.ts'
import type { N8nWorkflow } from '../../src/builder/workflow.ts'
import { buildAllWorkflows, ERROR_WORKFLOW_ID, WORKFLOW_CATALOG } from '../../src/workflows/index.ts'
import { ROOT, WORKFLOWS_DIR } from '../../src/harness/paths.ts'

const files = readdirSync(WORKFLOWS_DIR).filter((f) => f.endsWith('.json'))
const workflows = files.map((file) => ({ file, raw: readFileSync(join(WORKFLOWS_DIR, file), 'utf8') }))

const DEFAULT_NAMES =
  /^(HTTP Request|Code|If|IF|Set|Edit Fields|Merge|Switch|Webhook|Wait|Telegram|Schedule Trigger|Basic LLM Chain|Anthropic Chat Model|OpenAI Chat Model|Structured Output Parser|No Operation, do nothing|Respond to Webhook|Sticky Note|Error Trigger|Extract from File|Split Out|Crypto|Stop and Error|Form Trigger|n8n Form Trigger)\d*$/

const SECRET_PATTERNS: [string, RegExp][] = [
  ['Anthropic key', /sk-ant-[A-Za-z0-9_-]{10,}/],
  ['OpenAI key', /\bsk-(proj-)?[A-Za-z0-9]{20,}/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['Slack webhook', /hooks\.slack\.com\/services\//],
  ['Telegram bot token', /\b\d{8,10}:[A-Za-z0-9_-]{30,}\b/],
  ['Meta token', /\bEAA[A-Za-z0-9]{20,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['HubSpot private app token', /\bpat-[a-z]{2}\d?-[0-9a-f-]{20,}/],
  ['Bearer token', /Bearer\s+[A-Za-z0-9._-]{16,}/],
  ['n8n API key', /eyJhbGciOi[A-Za-z0-9._-]{20,}/],
]

function parsed(raw: string): N8nWorkflow {
  return JSON.parse(raw) as N8nWorkflow
}

describe('workflow files', () => {
  it('include the whole catalog', () => {
    expect(files.sort()).toEqual(WORKFLOW_CATALOG.map((w) => `${w.slug}.json`).sort())
  })

  it.each(workflows)('$file parses as an n8n workflow', ({ raw }) => {
    const wf = parsed(raw)
    expect(typeof wf.id).toBe('string')
    expect(wf.name).toBeTruthy()
    expect(Array.isArray(wf.nodes)).toBe(true)
    expect(wf.nodes.length).toBeGreaterThan(1)
    expect(typeof wf.connections).toBe('object')
  })

  it('match what the builder generates (run "npm run build:workflows" after changing src/workflows)', () => {
    for (const { slug, workflow } of buildAllWorkflows()) {
      const onDisk = JSON.parse(readFileSync(join(WORKFLOWS_DIR, `${slug}.json`), 'utf8'))
      expect(onDisk, slug).toEqual(JSON.parse(JSON.stringify(workflow)))
    }
  })
})

describe.each(workflows)('$file', ({ file, raw }) => {
  const wf = parsed(raw)

  it('has no hardcoded secrets', () => {
    for (const [label, pattern] of SECRET_PATTERNS) expect(raw, `${label} in ${file}`).not.toMatch(pattern)
  })

  it('has no hardcoded URLs: endpoints come from settings and credentials', () => {
    expect(raw.match(/https?:\/\/[^\s"'`\\]+/g) ?? []).toEqual([])
    expect(raw).not.toMatch(/localhost|127\.0\.0\.1/)
  })

  it('names every node, uniquely and not with a default name', () => {
    const names = wf.nodes.map((n) => n.name)
    expect(new Set(names).size).toBe(names.length)
    for (const name of names) {
      expect(name.trim().length, 'empty node name').toBeGreaterThan(2)
      expect(name, `default node name "${name}"`).not.toMatch(DEFAULT_NAMES)
    }
  })

  it('connects only existing nodes', () => {
    const names = new Set(wf.nodes.map((n) => n.name))
    for (const [from, byType] of Object.entries(wf.connections)) {
      expect(names.has(from), from).toBe(true)
      for (const outputs of Object.values(byType)) {
        for (const target of outputs.flat()) expect(names.has(target.node), `${from} -> ${target.node}`).toBe(true)
      }
    }
  })

  it('uses only the credentials of the pack', () => {
    const known = new Map(Object.values(CREDENTIALS).map((c) => [c.id, c]))
    for (const node of wf.nodes) {
      for (const [type, ref] of Object.entries(node.credentials ?? {})) {
        const credential = known.get(ref.id)
        expect(credential, `${node.name} uses unknown credential ${ref.id}`).toBeDefined()
        expect(credential?.type).toBe(type)
        expect(credential?.name).toBe(ref.name)
      }
    }
  })

  it('authenticates every HTTP call except the Slack incoming webhook', () => {
    for (const node of wf.nodes.filter((n) => n.type === 'n8n-nodes-base.httpRequest')) {
      if (String(node.parameters.url).includes('slackWebhookUrl')) continue
      expect(node.parameters.authentication, node.name).toBe('genericCredentialType')
      expect(node.credentials, node.name).toBeDefined()
    }
  })

  it('asks for a key on every webhook that strangers have no reason to call', () => {
    // The website form is public by nature; the approval links carry their own one-time token.
    const open = ['lead-capture', 'invoice-approval']
    for (const node of wf.nodes.filter((n) => n.type === 'n8n-nodes-base.webhook')) {
      const isOpen = open.includes(String(node.parameters.path))
      expect(node.parameters.authentication, node.name).toBe(isOpen ? undefined : 'headerAuth')
      expect(node.credentials?.httpHeaderAuth?.id, node.name).toBe(isOpen ? undefined : CREDENTIALS.webhook.id)
    }
  })

  it('writes to Sheets as plain text and to Slack without link previews', () => {
    for (const node of wf.nodes.filter((n) => n.type === 'n8n-nodes-base.httpRequest')) {
      const text = JSON.stringify(node.parameters)
      if (text.includes('valueInputOption')) expect(text, node.name).toContain('"value":"RAW"')
      if (text.includes('chat.postMessage')) expect(text, node.name).toContain('unfurl_links: false, unfurl_media: false')
    }
  })

  it('reports failures to the global error workflow', () => {
    if (wf.id === ERROR_WORKFLOW_ID) {
      expect(wf.nodes.some((n) => n.type === 'n8n-nodes-base.errorTrigger')).toBe(true)
      expect(wf.settings.errorWorkflow).toBeUndefined()
    } else {
      expect(wf.settings.errorWorkflow).toBe(ERROR_WORKFLOW_ID)
    }
  })
})

describe.each(WORKFLOW_CATALOG)('documentation for $slug', ({ slug, name }) => {
  const docPath = join(ROOT, 'docs', 'workflows', `${slug}.md`)

  it('has a doc page with the standard sections', () => {
    expect(existsSync(docPath), docPath).toBe(true)
    const doc = readFileSync(docPath, 'utf8')
    expect(doc).toContain(`# ${name}`)
    for (const section of ['## What it does', '## Trigger', '## Credentials', '## Sample payloads', '## Screenshot']) {
      expect(doc, `${slug}: missing "${section}"`).toContain(section)
    }
  })

  it('has a canvas screenshot', () => {
    expect(existsSync(join(ROOT, 'docs', 'screenshots', `${slug}-canvas.png`))).toBe(true)
  })

  it('has sample payloads that parse', () => {
    const dir = join(ROOT, 'samples', slug)
    const samples = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : []
    expect(samples.length).toBeGreaterThan(0)
    for (const sample of samples) expect(() => JSON.parse(readFileSync(join(dir, sample), 'utf8'))).not.toThrow()
  })
})
