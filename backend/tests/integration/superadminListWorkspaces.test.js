// GET /api/superadmin/workspaces — la lista del panel SuperAdmin → Workspaces.
// Lo que importa: cada workspace trae su último ingreso (el login más reciente de
// cualquier miembro, de UserLogin) o null si nadie entró nunca, y los tokens de IA
// son los del mes en curso (filtra AiTokenLog desde el 1° del mes).
jest.mock('../../src/lib/prisma', () => ({
  user:       { findUnique: jest.fn() },
  workspace:  { findMany: jest.fn() },
  aiTokenLog: { groupBy: jest.fn() },
  userLogin:  { groupBy: jest.fn() },
}))
jest.mock('../../src/lib/platformSettings', () => ({
  getSettings: jest.fn().mockResolvedValue({
    inactivityDeletionEnabled: false, inactivityDeletionDays: 60, inactivityDeletionGraceDays: 30, loginHistoryRetentionDays: 180,
  }),
}))
jest.mock('../../src/services/workspaceStorage.service', () => ({
  computeAllWorkspacesStorageUsage: jest.fn().mockResolvedValue([{ workspaceId: 1, total: 2048 }]),
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')

const auth = `Bearer ${jwt.sign(
  { userId: 99, workspaceId: null, role: 'owner', isSuperAdmin: true, name: 'Super', email: 'super@bliss.ar' },
  process.env.JWT_SECRET,
)}`

const ws = (id, extra = {}) => ({  // creados hace casi un año
  id, name: `WS ${id}`, slug: `ws${id}`, status: 'active', timezone: 'America/Argentina/Buenos_Aires',
  trialEndsAt: null, createdAt: new Date('2026-01-01T12:00:00Z'), subscription: null,
  billingExempt: false, inactivityDeletionExempt: false, deletionRequest: null,
  monthlyTokenLimit: 1000000, storageLimitMb: 20480,
  _count: { members: 3, projects: 2 }, ...extra,
})

beforeEach(() => {
  jest.clearAllMocks()
  prisma.user.findUnique.mockResolvedValue({ isSuperAdmin: true })
  prisma.workspace.findMany.mockResolvedValue([ws(1), ws(2)])
  prisma.aiTokenLog.groupBy.mockResolvedValue([{ workspaceId: 1, _sum: { inputTokens: 100, outputTokens: 50 } }])
  prisma.userLogin.groupBy.mockResolvedValue([{ workspaceId: 1, _max: { loginAt: new Date('2026-12-04T15:00:00Z') } }])
})

describe('GET /api/superadmin/workspaces', () => {
  it('devuelve el último ingreso por workspace, null si nadie entró', async () => {
    const res = await request(app).get('/api/superadmin/workspaces').set('Authorization', auth)
    expect(res.status).toBe(200)
    const [w1, w2] = res.body
    expect(w1.lastLoginAt).toBe('2026-12-04T15:00:00.000Z')
    expect(w2.lastLoginAt).toBeNull()
    expect(w1.memberCount).toBe(3)
    expect(w1.monthlyTokenUsed).toBe(150)
    expect(w2.monthlyTokenUsed).toBe(0)
    expect(w1.storageUsedBytes).toBe(2048)

    // Estado de borrado: ninguno marcado; el que nunca tuvo un ingreso y se creó hace
    // más de 60 días se marcaría (aunque el borrado esté apagado, es la vista previa).
    expect(w1.deletion).toBeNull()
    expect(w2.inactivity.eligible).toBe(true)
    expect(w2.inactivity.exempt).toBeNull()

    // El último ingreso agrupa por workspace e ignora los logins sin workspace.
    const loginArgs = prisma.userLogin.groupBy.mock.calls[0][0]
    expect(loginArgs.by).toEqual(['workspaceId'])
    expect(loginArgs.where).toEqual({ workspaceId: { not: null } })
    expect(loginArgs._max).toEqual({ loginAt: true })

    // Tokens: solo el mes en curso.
    const since = prisma.aiTokenLog.groupBy.mock.calls[0][0].where.createdAt.gte
    expect(since.getDate()).toBe(1)
  })
})
