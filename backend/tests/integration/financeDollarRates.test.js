jest.mock('../../src/lib/prisma', () => ({
  workspace:       { findUnique: jest.fn() },
  workspaceMember: { findUnique: jest.fn() },
  featureFlag:     { findUnique: jest.fn() },
}))
jest.mock('../../src/lib/dollarRates', () => ({
  ...jest.requireActual('../../src/lib/dollarRates'),
  getMonthlyRates: jest.fn(),
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const { getMonthlyRates } = require('../../src/lib/dollarRates')
const app     = require('../../src/app')

const WORKSPACE_ID = 1

function get(query) {
  const token = jwt.sign({ userId: 1, workspaceId: WORKSPACE_ID, role: 'member', isSuperAdmin: false, name: 'Test', email: 't@t.com' }, process.env.JWT_SECRET)
  return request(app).get('/api/finanzas/dollar-rates').query(query)
    .set('Authorization', `Bearer ${token}`).set('X-Workspace', 'bliss')
}

beforeEach(() => {
  jest.clearAllMocks()
  prisma.workspace.findUnique.mockResolvedValue({
    id: WORKSPACE_ID, slug: 'bliss', status: 'active', name: 'Bliss', disabledFeatureKeys: '[]',
    members: [{ workspaceId: WORKSPACE_ID, userId: 1, role: 'admin', active: true }],
  })
  prisma.featureFlag.findUnique.mockResolvedValue({ key: 'finanzas', enabledGlobally: true, enabledWorkspaceIds: '[]' })
})

describe('GET /api/finanzas/dollar-rates', () => {
  it('devuelve el promedio del blue de los meses pedidos, sin repetidos', async () => {
    getMonthlyRates.mockResolvedValue({ '2026-12': { rate: '1675.79', days: 19, from: '2026-12-01', to: '2026-12-19', partial: true, estimatedFrom: null } })
    const res = await get({ months: '2026-12, 2026-12' })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ kind: 'blue', rates: { '2026-12': expect.objectContaining({ rate: '1675.79', partial: true }) } })
    expect(getMonthlyRates).toHaveBeenCalledWith(['2026-12'], { kind: 'blue' })
  })

  it('400 sin meses o con un mes mal escrito', async () => {
    expect((await get({})).status).toBe(400)
    expect((await get({ months: '2026-13' })).status).toBe(400)
    expect((await get({ months: '2026-12,dic' })).status).toBe(400)
    expect(getMonthlyRates).not.toHaveBeenCalled()
  })
})
