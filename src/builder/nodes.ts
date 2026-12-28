import { jsonSchemaFor, PROMPTS, type PromptName } from '../prompts/index.ts'
import { CREDENTIALS, type CredentialKey } from './credentials.ts'
import { credential, stableUuid, type NodeSpec, type WorkflowBuilder } from './workflow.ts'

/** Node factories for the handful of n8n node types the pack uses. Versions match n8n 2.50. */

type Position = [number, number]

/** Expression that escapes a value for Slack text, so outside text cannot ping a channel or fake a link. */
export function slackEscape(expression: string): string {
  return `String(${expression}).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')`
}

/** Fields of every Slack message: no previews, so Slack does not open the links in it. */
export const SLACK_NO_PREVIEWS = 'unfurl_links: false, unfurl_media: false'

export interface WebhookOptions {
  path: string
  method?: 'GET' | 'POST'
  respond: 'immediately' | 'responseNode'
  /** Callers must send the header stored in the "Pack - Webhook key" credential. */
  requireKey?: boolean
}

export function webhook(name: string, position: Position, options: WebhookOptions): NodeSpec {
  return {
    name,
    position,
    type: 'n8n-nodes-base.webhook',
    typeVersion: 2.2,
    webhookId: '',
    parameters: {
      httpMethod: options.method ?? 'POST',
      path: options.path,
      ...(options.requireKey ? { authentication: 'headerAuth' } : {}),
      responseMode: options.respond === 'immediately' ? 'onReceived' : options.respond,
      options:
        options.respond === 'immediately'
          ? { responseCode: { values: { responseCode: 'customCode', customCode: 202 } }, responseData: '{"status":"accepted"}' }
          : {},
    },
    ...(options.requireKey ? { credentials: credential(CREDENTIALS.webhook) } : {}),
  }
}

export function respond(name: string, position: Position, options: { code: number; body: string; html?: boolean }): NodeSpec {
  return {
    name,
    position,
    type: 'n8n-nodes-base.respondToWebhook',
    typeVersion: 1.5,
    parameters: options.html
      ? {
          respondWith: 'text',
          responseBody: options.body,
          options: { responseCode: options.code, responseHeaders: { entries: [{ name: 'content-type', value: 'text/html; charset=utf-8' }] } },
        }
      : { respondWith: 'json', responseBody: options.body, options: { responseCode: options.code } },
  }
}

export function code(name: string, position: Position, jsCode: string, options: { perItem?: boolean; notes?: string } = {}): NodeSpec {
  return {
    name,
    position,
    type: 'n8n-nodes-base.code',
    typeVersion: 2,
    parameters: options.perItem ? { mode: 'runOnceForEachItem', jsCode: jsCode.trim() } : { jsCode: jsCode.trim() },
    ...(options.notes ? { notes: options.notes } : {}),
  }
}

type Operator =
  | { type: 'boolean'; operation: 'true' | 'false' }
  | { type: 'number'; operation: 'gt' | 'gte' | 'lt' | 'lte' | 'equals' }
  | { type: 'string'; operation: 'equals' | 'notEquals' | 'contains' | 'notEmpty' | 'empty' }

export interface Condition {
  left: string
  operator: Operator
  right?: string | number | boolean
}

function conditions(seed: string, list: Condition[], combinator: 'and' | 'or' = 'and') {
  return {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
    conditions: list.map((c, index) => {
      const singleValue = c.operator.type === 'boolean' || ['empty', 'notEmpty'].includes(c.operator.operation)
      return {
        id: stableUuid(`${seed}:${index}`),
        leftValue: c.left,
        rightValue: c.right ?? '',
        operator: singleValue ? { ...c.operator, singleValue: true } : c.operator,
      }
    }),
    combinator,
  }
}

export function ifNode(name: string, position: Position, list: Condition[], combinator: 'and' | 'or' = 'and'): NodeSpec {
  return {
    name,
    position,
    type: 'n8n-nodes-base.if',
    typeVersion: 2.2,
    parameters: { conditions: conditions(name, list, combinator), looseTypeValidation: true, options: {} },
  }
}

export function switchNode(name: string, position: Position, rules: { output: string; when: Condition[] }[], fallback: string): NodeSpec {
  return {
    name,
    position,
    type: 'n8n-nodes-base.switch',
    typeVersion: 3.2,
    parameters: {
      rules: {
        values: rules.map((rule) => ({
          conditions: conditions(`${name}:${rule.output}`, rule.when),
          renameOutput: true,
          outputKey: rule.output,
        })),
      },
      looseTypeValidation: true,
      options: { fallbackOutput: 'extra', renameFallbackOutput: fallback },
    },
  }
}

export interface HttpOptions {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  url: string
  credential?: CredentialKey
  /** Expression that evaluates to the request body object, without the leading "={{". */
  jsonBody?: string
  query?: Record<string, string>
  headers?: Record<string, string>
  responseFile?: boolean
  /** Safe-to-repeat calls (reads) retry on their own before the error workflow gets involved. */
  retry?: boolean
  onError?: NodeSpec['onError']
  notes?: string
}

export function http(name: string, position: Position, options: HttpOptions): NodeSpec {
  const parameters: Record<string, unknown> = { method: options.method, url: options.url }
  if (options.credential) {
    parameters.authentication = 'genericCredentialType'
    parameters.genericAuthType = CREDENTIALS[options.credential].type
  }
  if (options.query) {
    parameters.sendQuery = true
    parameters.queryParameters = { parameters: Object.entries(options.query).map(([key, value]) => ({ name: key, value })) }
  }
  if (options.headers) {
    parameters.sendHeaders = true
    parameters.headerParameters = { parameters: Object.entries(options.headers).map(([key, value]) => ({ name: key, value })) }
  }
  if (options.jsonBody) {
    parameters.sendBody = true
    parameters.specifyBody = 'json'
    // One line: n8n resolves a multi-line expression in this field to undefined.
    parameters.jsonBody = `={{ JSON.stringify(${options.jsonBody.trim().replace(/\s*\n\s*/g, ' ')}) }}`
  }
  parameters.options = options.responseFile ? { response: { response: { responseFormat: 'file' } } } : {}
  return {
    name,
    position,
    type: 'n8n-nodes-base.httpRequest',
    typeVersion: 4.2,
    parameters,
    ...(options.credential ? { credentials: credential(CREDENTIALS[options.credential]) } : {}),
    ...(options.retry ? { retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 } : {}),
    ...(options.onError ? { onError: options.onError } : {}),
    ...(options.notes ? { notes: options.notes } : {}),
  }
}

export function telegram(name: string, position: Position, options: { chatId: string; text: string }): NodeSpec {
  return {
    name,
    position,
    type: 'n8n-nodes-base.telegram',
    typeVersion: 1.2,
    parameters: {
      chatId: options.chatId,
      text: options.text,
      additionalFields: { appendAttribution: false, parse_mode: 'HTML', disable_web_page_preview: true },
    },
    credentials: credential(CREDENTIALS.telegram),
  }
}

export function sticky(name: string, position: Position, content: string, size: { width: number; height: number }, color = 7): NodeSpec {
  return {
    name,
    position,
    type: 'n8n-nodes-base.stickyNote',
    typeVersion: 1,
    parameters: { content: content.trim(), width: size.width, height: size.height, color },
  }
}

/**
 * Basic LLM Chain + Anthropic Chat Model + Structured Output Parser, wired together.
 * The model comes from $env.LLM_MODEL so one setting switches every AI step.
 */
export function addAiStep(
  wf: WorkflowBuilder,
  name: string,
  position: Position,
  options: { prompt: PromptName; inputs: Record<string, string> },
): string {
  const spec = PROMPTS[options.prompt]
  const text = spec.user.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    const expression = options.inputs[key]
    if (!expression) throw new Error(`No n8n expression for prompt input "${key}" in ${name}`)
    return `{{ ${expression} }}`
  })
  const [x, y] = position
  const chain = wf.add({
    name,
    position,
    type: '@n8n/n8n-nodes-langchain.chainLlm',
    typeVersion: 1.9,
    parameters: {
      promptType: 'define',
      text: `=${text}`,
      hasOutputParser: true,
      messages: { messageValues: [{ type: 'SystemMessagePromptTemplate', message: spec.system }] },
      batching: { batchSize: 3 },
    },
    retryOnFail: true,
    maxTries: 2,
    waitBetweenTries: 3000,
  })
  const model = wf.add({
    name: `${name} - model`,
    position: [x - 0.3, y + 1],
    type: '@n8n/n8n-nodes-langchain.lmChatAnthropic',
    typeVersion: 1.6,
    parameters: {
      model: { __rl: true, mode: 'id', value: "={{ $env.LLM_MODEL || 'claude-opus-5-5' }}" },
      // Current Claude models reject sampling settings and disabled thinking; effort is the dial.
      options: { maxTokensToSample: spec.maxTokens, thinkingMode: 'adaptive', effort: spec.effort },
    },
    credentials: credential(CREDENTIALS.anthropic),
  })
  const parser = wf.add({
    name: `${name} - schema`,
    position: [x + 0.5, y + 1],
    type: '@n8n/n8n-nodes-langchain.outputParserStructured',
    typeVersion: 1.3,
    parameters: { schemaType: 'manual', inputSchema: JSON.stringify(jsonSchemaFor(options.prompt), null, 2) },
  })
  wf.connect(model, chain, { type: 'ai_languageModel' })
  wf.connect(parser, chain, { type: 'ai_outputParser' })
  return chain
}

export interface Setting {
  key: string
  env: string
  number?: boolean
  optional?: boolean
}

/**
 * The "Load settings" Code node. Self-hosted n8n reads environment variables; on n8n Cloud the
 * client replaces each $env.NAME with a literal value in this one node.
 */
export function settingsNode(name: string, position: Position, settings: Setting[]): NodeSpec {
  const lines = settings.map((s) => `  ${s.key}: ${s.number ? `Number($env.${s.env})` : `$env.${s.env}`},`)
  const optional = settings.filter((s) => s.optional).map((s) => `'${s.key}'`)
  const js = `
// Settings for this workflow. On self-hosted n8n they come from environment variables
// (see .env.example). On n8n Cloud, replace each $env.NAME below with the literal value.
const settings = {
${lines.join('\n')}
};

const optional = [${optional.join(', ')}];
const missing = Object.entries(settings)
  .filter(([key, value]) => !optional.includes(key) && (value === undefined || value === '' || Number.isNaN(value)))
  .map(([key]) => key);
if (missing.length) {
  throw new Error('Missing settings: ' + missing.join(', ') + '. Set the environment variables or edit this node.');
}

return $input.all().map((item) => ({ json: { ...item.json, settings }, binary: item.binary }));
`
  return code(name, position, js)
}
