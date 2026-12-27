jest.mock('../../src/lib/prisma', () => ({
  workspace:       { findUnique: jest.fn() },
  workspaceMember: { findUnique: jest.fn() },
  notification:    { findMany: jest.fn() },
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const { INFO_TYPES } = require('../../src/lib/notificationCatalog')
const app     = require('../../src/app')

const token = jwt.sign({ userId: 1, workspaceId: 1, role: 'member', isSuperAdmin: false, name: 'Ana', email: 'a@t.com' }, process.env.JWT_SECRET)
const list = () => request(app).get('/api/notifications').set('Authorization', `Bearer ${token}`).set('X-Workspace', 'bliss')
const task = o => ({ status: 'BLOCKED', isAgentTask: false, userId: 2, createdById: 3, followers: [], ...o })

beforeEach(() => {
  jest.clearAllMocks()
  prisma.workspace.findUnique.mockResolvedValue({ id: 1, slug: 'bliss', status: 'active', name: 'Bliss' })
  prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: 1, userId: 1, role: 'member', active: true })
})

describe('GET /api/notifications', () => {
  it('lo pendiente tiene su propio límite: lo informativo no lo puede tapar', async () => {
    prisma.notification.findMany.mockResolvedValue([])
    const res = await list()
    expect(res.status).toBe(200)
    const calls = prisma.notification.findMany.mock.calls.map(c => c[0])
    const pending = calls.find(c => c.where.read === false)
    expect(pending.where).toMatchObject({ userId: 1, workspaceId: 1, type: { notIn: INFO_TYPES } })
    expect(calls.every(c => c.where.userId === 1 && c.where.workspaceId === 1 && c.take > 0)).toBe(true)
    // Las completadas, solo si la delegó o la sigue.
    expect(calls.find(c => c.where.type.in).where.OR).toEqual([
      { type: { not: 'COMPLETED' } }, { task: { createdById: 1 } }, { task: { followers: { some: { userId: 1 } } } },
    ])
  })

  it('devuelve un array ordenado, con pestaña y urgencia, sin exponer la tarea', async () => {
    prisma.notification.findMany
      .mockResolvedValueOnce([
        { id: 1, type: 'BLOCKED', createdAt: '2026-12-26T10:00:00Z', task: task({ createdById: 1 }) },
        { id: 2, type: 'TASK_COMMENT', createdAt: '2026-12-26T12:00:00Z', task: task() },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 3, type: 'COMPLETED', createdAt: '2026-12-26T11:00:00Z', task: task({ status: 'COMPLETED', createdById: 1 }) }])
    const { body } = await list()
    expect(body.map(n => [n.id, n.bucket, n.urgent, n.relation])).toEqual([
      [2, 'action', false, undefined], [3, 'info', false, 'delegated'], [1, 'action', true, undefined],
    ])
    expect(body.every(n => !('task' in n))).toBe(true)
  })
})
