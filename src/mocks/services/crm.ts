import { asRecord, bearerToken, json, Router } from '../http.ts'
import { now, type MockService } from '../service.ts'

/** HubSpot CRM v3 subset: contacts and deals with search, create, update and associations. */

export interface CrmObject {
  id: string
  properties: Record<string, string>
  createdAt: string
  updatedAt: string
  archived: false
  associations?: { contacts: string[] }
}

interface Filter {
  propertyName: string
  operator: string
  value?: unknown
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function hubspotError(status: number, category: string, message: string) {
  return json(status, { status: 'error', message, correlationId: '00000000-demo-0000-0000-000000000000', category })
}

function stringifyProperties(input: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(asRecord(input))) {
    if (value === null || value === undefined) continue
    out[key] = typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value)
  }
  return out
}

function matches(object: CrmObject, filter: Filter): boolean {
  const actual = object.properties[filter.propertyName]
  const expected = filter.value === undefined ? undefined : String(filter.value)
  switch (filter.operator) {
    case 'EQ':
      return actual !== undefined && expected !== undefined && actual.toLowerCase() === expected.toLowerCase()
    case 'NEQ':
      return actual?.toLowerCase() !== expected?.toLowerCase()
    case 'CONTAINS_TOKEN':
      return actual !== undefined && expected !== undefined && actual.toLowerCase().includes(expected.toLowerCase())
    case 'HAS_PROPERTY':
      return actual !== undefined && actual !== ''
    case 'NOT_HAS_PROPERTY':
      return actual === undefined || actual === ''
    default:
      return false
  }
}

export function createCrmService(token: string): MockService & {
  contacts: Map<string, CrmObject>
  deals: Map<string, CrmObject>
} {
  const contacts = new Map<string, CrmObject>()
  const deals = new Map<string, CrmObject>()
  let nextId = 1001

  function insert(store: Map<string, CrmObject>, properties: Record<string, string>): CrmObject {
    const stamp = now().toISOString()
    const object: CrmObject = {
      id: String(nextId++),
      properties: { ...properties, createdate: stamp, lastmodifieddate: stamp },
      createdAt: stamp,
      updatedAt: stamp,
      archived: false,
    }
    store.set(object.id, object)
    return object
  }

  function findByEmail(email: string): CrmObject | undefined {
    const needle = email.toLowerCase()
    return [...contacts.values()].find((c) => c.properties.email?.toLowerCase() === needle)
  }

  function seed(): void {
    contacts.clear()
    deals.clear()
    nextId = 1001
    insert(contacts, {
      email: 'ines.moreau@harborline-studio.test',
      firstname: 'Ines',
      lastname: 'Moreau',
      company: 'Harborline Studio (demo)',
      lifecyclestage: 'lead',
      lead_source: 'webinar',
    })
    insert(contacts, {
      email: 'tomas.reyes@quillforge.test',
      firstname: 'Tomas',
      lastname: 'Reyes',
      company: 'Quillforge (demo)',
      lifecyclestage: 'customer',
      lead_source: 'referral',
    })
  }

  function project(object: CrmObject, wanted: unknown): CrmObject {
    if (!Array.isArray(wanted) || wanted.length === 0) return object
    const properties: Record<string, string> = { hs_object_id: object.id }
    for (const key of wanted) {
      const value = object.properties[String(key)]
      if (value !== undefined) properties[String(key)] = value
    }
    return { ...object, properties }
  }

  function search(store: Map<string, CrmObject>, body: unknown) {
    const request = asRecord(body)
    const groups = Array.isArray(request.filterGroups) ? request.filterGroups : []
    const limit = Math.min(Number(request.limit ?? 10) || 10, 100)
    const results = [...store.values()].filter((object) => {
      if (groups.length === 0) return true
      return groups.some((group) => {
        const filters = asRecord(group).filters
        return Array.isArray(filters) && filters.every((f) => matches(object, asRecord(f) as unknown as Filter))
      })
    })
    return json(200, { total: results.length, results: results.slice(0, limit).map((o) => project(o, request.properties)) })
  }

  const router = new Router()

  router.post('/crm/v3/objects/contacts/search', (req) => search(contacts, req.body))
  router.post('/crm/v3/objects/deals/search', (req) => search(deals, req.body))

  router.get('/crm/v3/objects/contacts', () => json(200, { results: [...contacts.values()] }))
  router.get('/crm/v3/objects/deals', () => json(200, { results: [...deals.values()] }))

  router.get('/crm/v3/objects/contacts/:id', (req) => {
    const contact = contacts.get(req.params.id ?? '')
    return contact ? json(200, contact) : hubspotError(404, 'OBJECT_NOT_FOUND', 'resource not found')
  })

  router.post('/crm/v3/objects/contacts', (req) => {
    const properties = stringifyProperties(asRecord(req.body).properties)
    const email = properties.email
    if (!email) return hubspotError(400, 'VALIDATION_ERROR', 'Property "email" is required for this demo CRM.')
    if (!EMAIL_RE.test(email)) {
      return hubspotError(400, 'VALIDATION_ERROR', `Property values were not valid: email "${email}" is not a valid email`)
    }
    const existing = findByEmail(email)
    if (existing) return hubspotError(409, 'CONFLICT', `Contact already exists. Existing ID: ${existing.id}`)
    properties.email = email.toLowerCase()
    return json(201, insert(contacts, properties))
  })

  router.patch('/crm/v3/objects/contacts/:id', (req) => {
    const contact = contacts.get(req.params.id ?? '')
    if (!contact) return hubspotError(404, 'OBJECT_NOT_FOUND', 'resource not found')
    const stamp = now().toISOString()
    contact.properties = { ...contact.properties, ...stringifyProperties(asRecord(req.body).properties), lastmodifieddate: stamp }
    contact.updatedAt = stamp
    return json(200, contact)
  })

  router.post('/crm/v3/objects/deals', (req) => {
    const request = asRecord(req.body)
    const properties = stringifyProperties(request.properties)
    if (!properties.dealname) return hubspotError(400, 'VALIDATION_ERROR', 'Property "dealname" is required.')
    const contactIds: string[] = []
    for (const association of Array.isArray(request.associations) ? request.associations : []) {
      const id = String(asRecord(asRecord(association).to).id ?? '')
      if (!contacts.has(id)) return hubspotError(400, 'VALIDATION_ERROR', `Association target ${id} does not exist.`)
      contactIds.push(id)
    }
    const deal = insert(deals, { pipeline: 'default', dealstage: 'appointmentscheduled', ...properties })
    deal.associations = { contacts: contactIds }
    return json(201, deal)
  })

  seed()

  return {
    name: 'crm',
    prefix: '/crm',
    router,
    contacts,
    deals,
    authorize: (req) =>
      bearerToken(req.headers) === token
        ? undefined
        : hubspotError(401, 'INVALID_AUTHENTICATION', 'Authentication credentials not found.'),
    reset: seed,
    snapshot: () => ({ contacts: [...contacts.values()], deals: [...deals.values()] }),
  }
}
