jest.mock('../../src/lib/prisma', () => ({
  workspace:       { findUnique: jest.fn() },
  workspaceMember: { findUnique: jest.fn(), findMany: jest.fn() },
  vacationRequest: { findMany: jest.fn() },
  notification:    { findMany: jest.fn(), updateMany: jest.fn() },
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const { INFO_TYPES } = require('../../src/lib/notificationCatalog')
const { closeNotifications } = require('../../src/lib/notificationEmitter')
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

  it('lo ya resuelto llega como leído y sin acciones', async () => {
    prisma.notification.findMany.mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 1, type: 'BLOCKED', read: false, createdAt: '2026-12-26T10:00:00Z', task: task({ status: 'PAUSED', createdById: 1 }) }])
      .mockResolvedValueOnce([])
    const { body } = await list()
    expect(body[0]).toMatchObject({ read: true, urgent: false, action: null })
  })

  it('el comentario no se muestra a quien salió de un proyecto privado', async () => {
    const row = (id, members) => ({
      id, type: 'TASK_COMMENT', createdAt: '2026-12-26T10:00:00Z', task: task(), taskComment: { content: 'secreto' },
      project: { id: 7, name: 'Acme', isPrivate: true, members },
    })
    prisma.notification.findMany.mockResolvedValueOnce([row(1, []), row(2, [{ userId: 1 }])]).mockResolvedValueOnce([]).mockResolvedValueOnce([])
    const { body } = await list()
    expect(body.map(n => n.excerpt)).toEqual([null, 'secreto'])
    expect(body[0].project).toEqual({ id: 7, name: 'Acme' })
  })

  it('una solicitud trae el saldo y quién coincide, solo a quien puede decidirla', async () => {
    const row = {
      id: 1, type: 'VACATION_REQUEST', vacationRequestId: 9, createdAt: '2026-12-26T10:00:00Z', task: null,
      vacationRequest: { id: 9, userId: 2, type: 'vacaciones', startDate: '2027-01-04', endDate: '2027-01-08', observation: 'Viaje' },
    }
    const rows = () => prisma.notification.findMany.mockResolvedValueOnce([row]).mockResolvedValueOnce([]).mockResolvedValueOnce([])
    prisma.workspaceMember.findMany.mockResolvedValue([{ userId: 2, vacationDays: 3 }])
    prisma.vacationRequest.findMany.mockResolvedValue([{ userId: 4, startDate: '2027-01-08', endDate: '2027-01-09', user: { name: 'Luis' } }])

    prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: 1, userId: 1, role: 'admin', active: true })
    rows()
    const admin = (await list()).body[0]
    expect(admin).toMatchObject({ action: 'leave', review: { balance: { from: 3, to: -2 }, overlaps: ['Luis'], note: 'Viaje' } })
    expect(admin.vacationRequest).toBeUndefined()

    prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: 1, userId: 1, role: 'member', active: true })
    rows()
    const member = (await list()).body[0]
    expect(member.action).toBeNull()
    expect(member.review).toBeUndefined()
  })
})

describe('POST /api/notifications/unread', () => {
  const post = body => request(app).post('/api/notifications/unread').set('Authorization', `Bearer ${token}`).set('X-Workspace', 'bliss').send(body)

  it('solo toca las propias, y pide ids', async () => {
    prisma.notification.updateMany.mockResolvedValue({ count: 1 })
    expect((await post({ ids: [5, 'x'] })).status).toBe(200)
    expect(prisma.notification.updateMany).toHaveBeenCalledWith({ where: { userId: 1, workspaceId: 1, id: { in: [5] } }, data: { read: false } })
    expect((await post({})).status).toBe(400)
  })
})

describe('closeNotifications', () => {
  it('marca leídas las abiertas, y un error nunca llega a quien la llama', async () => {
    prisma.notification.findMany.mockResolvedValueOnce([{ id: 3, userId: 1, workspaceId: 1 }])
    await closeNotifications({ taskId: 8, type: 'BLOCKED' })
    expect(prisma.notification.findMany.mock.calls[0][0].where).toEqual({ taskId: 8, type: 'BLOCKED', read: false })
    expect(prisma.notification.updateMany).toHaveBeenCalledWith({ where: { id: { in: [3] } }, data: { read: true } })
    const log = jest.spyOn(console, 'error').mockImplementation(() => {})
    prisma.notification.findMany.mockRejectedValueOnce(new Error('db'))
    await expect(closeNotifications({ taskId: 8 })).resolves.toBeUndefined()
    log.mockRestore()
  })
})
