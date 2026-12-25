// Orígenes de lead personalizados (Workspace.salesCustomOrigins): listado con
// el catálogo base, alta/renombre/baja admin-only, y que un lead acepte un
// origen propio del workspace pero no uno que no existe.
jest.mock('../../src/lib/prisma', () => {
  const prisma = {
    workspace: { findUnique: jest.fn(), update: jest.fn() },
    featureFlag: { findUnique: jest.fn() },
    workspaceMember: { findUnique: jest.fn() },
    company: { findFirst: jest.fn() },
    lead: { groupBy: jest.fn(), count: jest.fn(), create: jest.fn() },
    leadActivity: { create: jest.fn() },
    whatsappConversation: { findFirst: jest.fn() },
  }
  prisma.$transaction = jest.fn((arg) => (typeof arg === 'function' ? arg(prisma) : Promise.all(arg)))
  return prisma
})

const request = require('supertest')
const jwt = require('jsonwebtoken')
const prisma = require('../../src/lib/prisma')
const app = require('../../src/app')
const { makeCustomOriginKey, customOriginsOf, isValidOriginFor } = require('../../src/lib/salesCatalog')

const WORKSPACE_ID = 1
let customOrigins

function token(role) {
  return `Bearer ${jwt.sign({ userId: 1, workspaceId: WORKSPACE_ID, role, isSuperAdmin: false, name: 'T', email: 't@b.ar' }, process.env.JWT_SECRET)}`
}

function mockWorkspace(role = 'admin') {
  prisma.workspace.findUnique.mockImplementation(() => Promise.resolve({
    id: WORKSPACE_ID, slug: 'bliss', status: 'active', name: 'Bliss', timezone: 'America/Argentina/Buenos_Aires',
    moduleAccess: {}, disabledFeatureKeys: '[]', salesCustomOrigins: customOrigins,
    members: [{ workspaceId: WORKSPACE_ID, userId: 1, role, teamRole: null, active: true }],
  }))
  prisma.workspace.update.mockImplementation(({ data }) => {
    customOrigins = data.salesCustomOrigins
    return Promise.resolve({ id: WORKSPACE_ID, salesCustomOrigins: customOrigins })
  })
  prisma.featureFlag.findUnique.mockResolvedValue({ key: 'ventas', enabledGlobally: true, enabledWorkspaceIds: '[]' })
  prisma.workspaceMember.findUnique.mockResolvedValue({ active: true })
}

const call = (method, url, role = 'admin') =>
  request(app)[method](url).set('X-Workspace', 'bliss').set('Authorization', token(role))

beforeEach(() => {
  jest.clearAllMocks()
  customOrigins = [{ key: 'c_grok', label: 'Grok' }]
  mockWorkspace()
  prisma.lead.groupBy.mockResolvedValue([{ origin: 'c_grok', _count: { _all: 4 } }, { origin: null, _count: { _all: 9 } }])
  prisma.lead.count.mockResolvedValue(0)
})

describe('salesCatalog — orígenes personalizados', () => {
  it('genera keys con prefijo, sin acentos y sin chocar', () => {
    expect(makeCustomOriginKey('Claude Duet')).toBe('c_claude_duet')
    expect(makeCustomOriginKey('Campaña Ñandú!')).toBe('c_campana_nandu')
    expect(makeCustomOriginKey('Grok', ['c_grok'])).toBe('c_grok_2')
    expect(makeCustomOriginKey('!!!')).toBe('c_origen')
  })

  it('descarta entradas rotas, sin prefijo o repetidas', () => {
    const ws = { salesCustomOrigins: [{ key: 'c_a', label: ' A ' }, { key: 'email', label: 'Pisar email' }, { key: 'c_a', label: 'dup' }, null, { key: 'c_b' }] }
    expect(customOriginsOf(ws)).toEqual([{ key: 'c_a', label: 'A' }])
    expect(customOriginsOf({ salesCustomOrigins: 'roto' })).toEqual([])
  })

  it('valida contra el catálogo base + los del workspace', () => {
    const ws = { salesCustomOrigins: [{ key: 'c_grok', label: 'Grok' }] }
    expect(isValidOriginFor(ws, 'email')).toBe(true)
    expect(isValidOriginFor(ws, 'c_grok')).toBe(true)
    expect(isValidOriginFor(ws, 'c_otro')).toBe(false)
    expect(isValidOriginFor(ws, null)).toBe(true)
  })
})

describe('GET /api/ventas/origins', () => {
  it('lista el catálogo base y después los propios, con cuántos leads los usan', async () => {
    const res = await call('get', '/api/ventas/origins', 'member')
    expect(res.status).toBe(200)
    expect(res.body[0]).toMatchObject({ key: 'sitio_web', custom: false, leadCount: 0 })
    expect(res.body.at(-1)).toEqual({ key: 'c_grok', label: 'Grok', custom: true, leadCount: 4 })
  })
})

describe('POST /api/ventas/origins', () => {
  it('crea un origen con key estable', async () => {
    const res = await call('post', '/api/ventas/origins').send({ label: '  Claude   Duet ' })
    expect(res.status).toBe(201)
    expect(customOrigins).toEqual([{ key: 'c_grok', label: 'Grok' }, { key: 'c_claude_duet', label: 'Claude Duet' }])
    expect(res.body.some(o => o.key === 'c_claude_duet' && o.custom)).toBe(true)
  })

  it('rechaza un nombre repetido (también contra el catálogo base) y uno vacío', async () => {
    expect((await call('post', '/api/ventas/origins').send({ label: 'grok' })).status).toBe(409)
    expect((await call('post', '/api/ventas/origins').send({ label: 'Email' })).status).toBe(409)
    expect((await call('post', '/api/ventas/origins').send({ label: '  ' })).status).toBe(400)
    expect(prisma.workspace.update).not.toHaveBeenCalled()
  })

  it('un miembro no admin no puede crear', async () => {
    mockWorkspace('member')
    const res = await call('post', '/api/ventas/origins', 'member').send({ label: 'X' })
    expect(res.status).toBe(403)
  })
})

describe('PATCH / DELETE /api/ventas/origins/:key', () => {
  it('renombra sin cambiar la key', async () => {
    const res = await call('patch', '/api/ventas/origins/c_grok').send({ label: 'Grok (xAI)' })
    expect(res.status).toBe(200)
    expect(customOrigins).toEqual([{ key: 'c_grok', label: 'Grok (xAI)' }])
  })

  it('los del catálogo base no se editan ni se borran', async () => {
    expect((await call('patch', '/api/ventas/origins/email').send({ label: 'Mail' })).status).toBe(404)
    expect((await call('delete', '/api/ventas/origins/email')).status).toBe(404)
  })

  it('no borra uno que usan leads', async () => {
    prisma.lead.count.mockResolvedValue(4)
    const res = await call('delete', '/api/ventas/origins/c_grok')
    expect(res.status).toBe(409)
    expect(res.body.leadCount).toBe(4)
    expect(prisma.workspace.update).not.toHaveBeenCalled()
  })

  it('borra uno sin leads', async () => {
    const res = await call('delete', '/api/ventas/origins/c_grok')
    expect(res.status).toBe(200)
    expect(customOrigins).toEqual([])
  })
})

describe('POST /api/ventas/leads con origen propio', () => {
  beforeEach(() => {
    prisma.company.findFirst.mockResolvedValue({ id: 1 })
    prisma.lead.create.mockImplementation(({ data }) => Promise.resolve({ id: 7, ...data, company: { id: 1, name: 'Acme' } }))
  })

  it('acepta una key propia del workspace', async () => {
    const res = await call('post', '/api/ventas/leads').send({ companyId: 1, origin: 'c_grok' })
    expect(res.status).toBe(201)
    expect(prisma.lead.create.mock.calls[0][0].data.origin).toBe('c_grok')
  })

  it('rechaza una key que no existe', async () => {
    const res = await call('post', '/api/ventas/leads').send({ companyId: 1, origin: 'c_inventado' })
    expect(res.status).toBe(400)
  })
})
