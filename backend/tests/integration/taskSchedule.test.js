// PATCH /api/tasks/:id/schedule — "Programar para otro día" (organization.controller.js#scheduleTask).
jest.mock('../../src/lib/prisma', () => ({
  workspace:       { findUnique: jest.fn() },
  workspaceMember: { findUnique: jest.fn() },
  task: {
    findFirst: jest.fn(),
    update:    jest.fn(),
  },
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')

const SECRET         = process.env.JWT_SECRET
const WORKSPACE_SLUG = 'bliss'
const WORKSPACE_ID   = 1
const FUTURE         = '2099-01-15'

function authHeader(userId = 1) {
  const token = jwt.sign(
    { userId, workspaceId: WORKSPACE_ID, role: 'member', isSuperAdmin: false, name: 'Test', email: 't@t.com' },
    SECRET,
  )
  return `Bearer ${token}`
}

function makeTask(overrides = {}) {
  return {
    id: 1, userId: 1, status: 'PENDING', isBacklog: false, starred: 0,
    description: 'Tarea de prueba', recurrenceId: null, dueDate: null, scheduledFor: null,
    calendarEventParticipant: null, meetingParticipant: null, eosMeetingParticipant: null,
    ...overrides,
  }
}

function schedule(body, userId) {
  return request(app)
    .patch('/api/tasks/1/schedule')
    .set('Authorization', authHeader(userId))
    .set('X-Workspace', WORKSPACE_SLUG)
    .send(body)
}

describe('PATCH /api/tasks/:id/schedule', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    prisma.workspace.findUnique.mockResolvedValue({ id: WORKSPACE_ID, slug: WORKSPACE_SLUG, status: 'active', name: 'Bliss', timezone: 'America/Argentina/Buenos_Aires' })
    prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: WORKSPACE_ID, userId: 1, role: 'member', active: true })
    prisma.task.update.mockImplementation(({ data }) => Promise.resolve(makeTask(data)))
  })

  it('programa una tarea pendiente: fecha, fuera del Backlog y sin estrella', async () => {
    prisma.task.findFirst.mockResolvedValue(makeTask({ isBacklog: true, starred: 2 }))
    const res = await schedule({ date: FUTURE })
    expect(res.status).toBe(200)
    expect(prisma.task.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 1 },
      data: { scheduledFor: FUTURE, isBacklog: false, starred: 0 },
    }))
    expect(res.body.scheduledFor).toBe(FUTURE)
  })

  it('programa una tarea pausada (conserva su estado)', async () => {
    prisma.task.findFirst.mockResolvedValue(makeTask({ status: 'PAUSED' }))
    const res = await schedule({ date: FUTURE })
    expect(res.status).toBe(200)
    const { data } = prisma.task.update.mock.calls[0][0]
    expect(data).not.toHaveProperty('status')
  })

  it('cambia la fecha de una tarea que ya era futura', async () => {
    prisma.task.findFirst.mockResolvedValue(makeTask({ scheduledFor: '2099-01-02' }))
    const res = await schedule({ date: FUTURE })
    expect(res.status).toBe(200)
  })

  it.each([
    ['en curso',   { status: 'IN_PROGRESS' }],
    ['bloqueada',  { status: 'BLOCKED' }],
    ['completada', { status: 'COMPLETED' }],
    ['recurrente', { recurrenceId: 7 }],
    ['reserva de una reunión del Calendario', { calendarEventParticipant: { id: 3 } }],
    ['de una reunión de proyecto', { meetingParticipant: { id: 3 } }],
    ['de una reunión L10', { eosMeetingParticipant: { id: 3 } }],
    ['con fecha límite anterior al día elegido', { dueDate: '2099-01-10' }],
  ])('400 si la tarea está %s', async (_label, overrides) => {
    prisma.task.findFirst.mockResolvedValue(makeTask(overrides))
    const res = await schedule({ date: FUTURE })
    expect(res.status).toBe(400)
    expect(prisma.task.update).not.toHaveBeenCalled()
  })

  it('acepta una fecha límite igual o posterior al día elegido', async () => {
    prisma.task.findFirst.mockResolvedValue(makeTask({ dueDate: FUTURE }))
    const res = await schedule({ date: FUTURE })
    expect(res.status).toBe(200)
  })

  it.each([
    ['sin fecha', {}],
    ['con formato inválido', { date: '15/01/2099' }],
    ['en el pasado', { date: '2020-01-01' }],
  ])('400 %s', async (_label, body) => {
    prisma.task.findFirst.mockResolvedValue(makeTask())
    const res = await schedule(body)
    expect(res.status).toBe(400)
    expect(prisma.task.update).not.toHaveBeenCalled()
  })

  it('404 si la tarea es de otra persona', async () => {
    prisma.task.findFirst.mockResolvedValue(makeTask({ userId: 2 }))
    const res = await schedule({ date: FUTURE })
    expect(res.status).toBe(404)
    expect(prisma.task.update).not.toHaveBeenCalled()
  })

  it('404 si la tarea no existe en el workspace', async () => {
    prisma.task.findFirst.mockResolvedValue(null)
    const res = await schedule({ date: FUTURE })
    expect(res.status).toBe(404)
  })
})
