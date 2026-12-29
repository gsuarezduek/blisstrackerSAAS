// Leer Finanzas por MCP exige lo mismo que en la app: el flag `finanzas` prendido y
// que la PERSONA dueña del token sea admin/owner o tenga un rol habilitado. Se firma
// con `mintInternalToken` (el token real del puente) para que el test se rompa si
// cambia su forma — mismo criterio que mcpEosReadAccess.test.js.
jest.mock('../../src/lib/prisma', () => ({
  workspace:       { findUnique: jest.fn() },
  workspaceMember: { findUnique: jest.fn() },
  featureFlag:     { findUnique: jest.fn() },
  financeMovement: { findMany: jest.fn() },
}))

const request = require('supertest')
const prisma = require('../../src/lib/prisma')
const { mintInternalToken } = require('../../src/mcp/apiBridge')
const app = require('../../src/app')

const WORKSPACE = { id: 7, slug: 'bliss', status: 'active', name: 'B', timezone: 'America/Argentina/Buenos_Aires', disabledFeatureKeys: '[]' }

const read = () => request(app).get('/api/finanzas/movements')
  .set('Authorization', `Bearer ${mintInternalToken(1, 55, 'Grok')}`).set('X-Workspace', 'bliss')
const memberIs = fields => prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: 7, userId: 1, active: true, teamRole: 'DESIGNER', ...fields })

beforeEach(() => {
  jest.clearAllMocks()
  prisma.workspace.findUnique.mockResolvedValue(WORKSPACE)
  prisma.featureFlag.findUnique.mockResolvedValue({ key: 'finanzas', enabledGlobally: true, enabledWorkspaceIds: '[]' })
  prisma.financeMovement.findMany.mockResolvedValue([])
})

it.each(['admin', 'owner'])('%s: puede leer, y solo lo de su workspace', async (role) => {
  memberIs({ role })
  expect((await read()).status).toBe(200)
  expect(prisma.financeMovement.findMany.mock.calls[0][0].where.workspaceId).toBe(7)
})

it('member sin rol habilitado: 403 y no se consulta nada', async () => {
  memberIs({ role: 'member' })
  expect((await read()).status).toBe(403)
  expect(prisma.financeMovement.findMany).not.toHaveBeenCalled()
})

it('módulo apagado: tampoco para un admin', async () => {
  memberIs({ role: 'admin' })
  prisma.featureFlag.findUnique.mockResolvedValue({ key: 'finanzas', enabledGlobally: false, enabledWorkspaceIds: '[]' })
  expect((await read()).status).toBeGreaterThanOrEqual(400)
  expect(prisma.financeMovement.findMany).not.toHaveBeenCalled()
})
