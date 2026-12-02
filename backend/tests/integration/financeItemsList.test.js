jest.mock('../../src/lib/prisma', () => {
  const m = {
    workspace:       { findUnique: jest.fn() },
    workspaceMember: { findUnique: jest.fn() },
    featureFlag:     { findUnique: jest.fn() },
    financeItem:     { findMany: jest.fn() },
  }
  m.$transaction = jest.fn(arg => (typeof arg === 'function' ? arg(m) : Promise.all(arg)))
  return m
})

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')

const WORKSPACE_ID = 1

function authHeader() {
  const token = jwt.sign(
    { userId: 1, workspaceId: WORKSPACE_ID, role: 'admin', isSuperAdmin: false, name: 'Test', email: 't@t.com' },
    process.env.JWT_SECRET,
  )
  return `Bearer ${token}`
}

beforeEach(() => {
  jest.clearAllMocks()
  prisma.workspace.findUnique.mockResolvedValue({
    id: WORKSPACE_ID, slug: 'bliss', status: 'active', name: 'Bliss', disabledFeatureKeys: '[]',
    members: [{ workspaceId: WORKSPACE_ID, userId: 1, role: 'admin', active: true }],
  })
  prisma.featureFlag.findUnique.mockResolvedValue({ key: 'finanzas', enabledGlobally: true, enabledWorkspaceIds: '[]' })
  prisma.financeItem.findMany.mockResolvedValue([])
})

const get = qs => request(app).get(`/api/finanzas/items${qs}`).set('Authorization', authHeader()).set('X-Workspace', 'bliss')

describe('GET /api/finanzas/items — conteos de uso', () => {
  it('sin withCounts no pide conteos (los selectores no los necesitan)', async () => {
    const res = await get('')
    expect(res.status).toBe(200)
    expect(prisma.financeItem.findMany.mock.calls[0][0].include._count).toBeUndefined()
  })

  it('con withCounts=true cuenta solo movimientos y facturas vivos', async () => {
    const res = await get('?withCounts=true')
    expect(res.status).toBe(200)
    expect(prisma.financeItem.findMany.mock.calls[0][0].include._count).toEqual({
      select: { movements: { where: { deletedAt: null } }, invoices: { where: { deletedAt: null } } },
    })
  })
})
