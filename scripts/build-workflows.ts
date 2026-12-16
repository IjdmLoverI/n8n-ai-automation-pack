// Writes workflows/*.json from src/workflows and the sample payloads under samples/.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, WORKFLOWS_DIR } from '../src/harness/paths.ts'
import { SAMPLES_BY_WORKFLOW } from '../src/samples/index.ts'
import { buildAllWorkflows } from '../src/workflows/index.ts'

mkdirSync(WORKFLOWS_DIR, { recursive: true })
for (const { slug, workflow } of buildAllWorkflows()) {
  writeFileSync(join(WORKFLOWS_DIR, `${slug}.json`), `${JSON.stringify(workflow, null, 2)}\n`)
  console.log(`workflows/${slug}.json  (${workflow.nodes.length} nodes)`)
}

for (const [slug, samples] of Object.entries(SAMPLES_BY_WORKFLOW)) {
  const dir = join(ROOT, 'samples', slug)
  mkdirSync(dir, { recursive: true })
  for (const [name, payload] of Object.entries(samples)) {
    writeFileSync(join(dir, `${name}.json`), `${JSON.stringify(payload, null, 2)}\n`)
  }
  console.log(`samples/${slug}/  (${Object.keys(samples).length} files)`)
}
