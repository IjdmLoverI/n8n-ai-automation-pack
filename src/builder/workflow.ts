import { createHash } from 'node:crypto'

/** Small typed builder for n8n workflow JSON. Ids are derived from names so rebuilds are byte-stable. */

export interface CredentialRef {
  id: string
  name: string
  type: string
}

export interface N8nNode {
  id: string
  name: string
  type: string
  typeVersion: number
  position: [number, number]
  parameters: Record<string, unknown>
  credentials?: Record<string, { id: string; name: string }>
  webhookId?: string
  retryOnFail?: boolean
  maxTries?: number
  waitBetweenTries?: number
  onError?: 'stopWorkflow' | 'continueRegularOutput' | 'continueErrorOutput'
  alwaysOutputData?: boolean
  executeOnce?: boolean
  notes?: string
  notesInFlow?: boolean
}

type ConnectionType = 'main' | 'ai_languageModel' | 'ai_outputParser'

interface Connection {
  node: string
  type: ConnectionType
  index: number
}

export interface N8nWorkflow {
  id: string
  name: string
  active: boolean
  nodes: N8nNode[]
  connections: Record<string, Partial<Record<ConnectionType, Connection[][]>>>
  settings: Record<string, unknown>
  pinData: Record<string, never>
  meta: Record<string, unknown>
  tags: { name: string }[]
}

export type NodeSpec = Omit<N8nNode, 'id' | 'position'> & { position: [number, number] }

const GRID_X = 240
const GRID_Y = 180

/** UUID-shaped id from a stable seed (not a real v4 UUID, but n8n only needs uniqueness). */
export function stableUuid(seed: string): string {
  const hex = createHash('sha1').update(seed).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export function credential(ref: CredentialRef): Record<string, { id: string; name: string }> {
  return { [ref.type]: { id: ref.id, name: ref.name } }
}

export class WorkflowBuilder {
  private readonly nodes: N8nNode[] = []
  private readonly connections: N8nWorkflow['connections'] = {}
  private readonly meta: { id: string; name: string; tags: string[]; settings?: Record<string, unknown> }

  constructor(meta: { id: string; name: string; tags: string[]; settings?: Record<string, unknown> }) {
    this.meta = meta
  }

  /** Adds a node; `position` is in grid units and converted to canvas pixels. */
  add(spec: NodeSpec): string {
    if (this.nodes.some((n) => n.name === spec.name)) throw new Error(`Duplicate node name "${spec.name}"`)
    const [col, row] = spec.position
    const node: N8nNode = {
      ...spec,
      id: stableUuid(`${this.meta.id}:${spec.name}`),
      position: [Math.round(col * GRID_X), Math.round(row * GRID_Y)],
    }
    if (spec.webhookId === '') node.webhookId = stableUuid(`${this.meta.id}:${spec.name}:webhook`)
    this.nodes.push(node)
    return spec.name
  }

  connect(from: string, to: string, options: { output?: number; input?: number; type?: ConnectionType } = {}): this {
    const type = options.type ?? 'main'
    const output = options.output ?? 0
    for (const name of [from, to]) {
      if (!this.nodes.some((n) => n.name === name)) throw new Error(`Unknown node "${name}" in connection`)
    }
    const byType = (this.connections[from] ??= {})
    const outputs = (byType[type] ??= [])
    while (outputs.length <= output) outputs.push([])
    outputs[output]?.push({ node: to, type, index: options.input ?? 0 })
    return this
  }

  /** Connects a chain of main outputs: a -> b -> c. */
  chain(...names: string[]): this {
    for (let i = 0; i < names.length - 1; i++) this.connect(names[i] as string, names[i + 1] as string)
    return this
  }

  build(): N8nWorkflow {
    return {
      id: this.meta.id,
      name: this.meta.name,
      active: false,
      nodes: this.nodes,
      connections: this.connections,
      settings: {
        executionOrder: 'v1',
        saveDataErrorExecution: 'all',
        saveDataSuccessExecution: 'all',
        saveManualExecutions: true,
        saveExecutionProgress: true,
        callerPolicy: 'workflowsFromSameOwner',
        ...this.meta.settings,
      },
      pinData: {},
      meta: { templateCredsSetupCompleted: false },
      // Keep tag names unique per workflow: n8n's CLI import creates a new tag once per workflow that
      // uses it and fails on the second copy.
      tags: this.meta.tags.map((name) => ({ name })),
    }
  }
}
