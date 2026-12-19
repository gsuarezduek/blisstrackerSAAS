// Quién puede editar una tarea (PATCH /tasks/:id): el responsable, quien la delegó y
// admin/owner — el mismo criterio que borrar y que el lápiz del detalle (TaskCommentsModal
// `canEdit`). Más los dos cuidados de la reasignación: una tarea humana en curso no se
// pasa, y al responsable anterior se le avisa si otra persona le sacó la tarea.

jest.mock('../../src/lib/prisma', () => {
  const m = {
    workspace:       { findUnique: jest.fn() },
    workspaceMember: { findUnique: jest.fn(), findMany: jest.fn() },
    user:            { findUnique: jest.fn() },
    project:         { findFirst: jest.fn(), findUnique: jest.fn() },
    task:            { findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
    taskRecurrence:  { update: jest.fn() },
    workDay:         { findUnique: jest.fn(), create: jest.fn() },
    notification:    { create: jest.fn(), createMany: jest.fn() },
  }
  m.$transaction = jest.fn(arg => (typeof arg === 'function' ? arg(m) : Promise.all(arg)))
  return m
})
jest.mock('../../src/services/pushNotification.service', () => ({ sendPushToUser: jest.fn(() => Promise.resolve()) }))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')

const SECRET         = process.env.JWT_SECRET
const WORKSPACE_SLUG = 'bliss'
const WORKSPACE_ID   = 1
const TZ             = 'America/Argentina/Buenos_Aires'
const TODAY          = new Date().toLocaleDateString('en-CA', { timeZone: TZ })

// Ana (1) delegó la tarea a Beto (2). Carla (3) es otra persona del equipo. Admin = 9.
function auth({ userId = 1, role = 'member', mcpTokenId } = {}) {
  return `Bearer ${jwt.sign(
    { userId, workspaceId: WORKSPACE_ID, role, isSuperAdmin: false, name: 'Quien edita', email: 'x@t.com', ...(mcpTokenId ? { mcpTokenId } : {}) },
    SECRET,
  )}`
}

function asMember(userId, role = 'member') {
  const member = { workspaceId: WORKSPACE_ID, userId, role, active: true }
  prisma.workspace.findUnique.mockResolvedValue({
    id: WORKSPACE_ID, slug: WORKSPACE_SLUG, status: 'active', name: 'Bliss', timezone: TZ, members: [member],
  })
  return auth({ userId, role })
}

function makeTask(overrides = {}) {
  return {
    id: 1, userId: 2, createdById: 1, projectId: 1, status: 'PENDING', description: 'Enviar propuesta',
    scheduledFor: null, dueDate: null, recurrenceId: null, isAgentTask: false,
    project: { id: 1, name: 'P' }, _count: { comments: 0 },
    ...overrides,
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  prisma.project.findUnique.mockResolvedValue({ id: 1, isPrivate: false })
  prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: WORKSPACE_ID, active: true, role: 'member' })
  prisma.workDay.findUnique.mockResolvedValue({ id: 10, date: TODAY })
  prisma.user.findUnique.mockResolvedValue({ name: 'Carla' })
  prisma.task.findFirst.mockResolvedValue(makeTask())
  prisma.task.update.mockImplementation(({ data }) => Promise.resolve(makeTask(data)))
  prisma.task.findUnique.mockResolvedValue(makeTask())
})

const edit = (body, headers) => request(app).patch('/api/tasks/1').set('Authorization', headers).set('X-Workspace', WORKSPACE_SLUG).send(body)

describe('PATCH /tasks/:id — quién edita', () => {
  it('quien delegó corrige el texto (antes: 403 con el lápiz a la vista)', async () => {
    const res = await edit({ description: 'Enviar propuesta v2' }, asMember(1))
    expect(res.status).toBe(200)
    expect(prisma.task.update.mock.calls[0][0].data.description).toBe('Enviar propuesta v2')
  })

  it('el responsable sigue pudiendo', async () => {
    const res = await edit({ description: 'Otro texto' }, asMember(2))
    expect(res.status).toBe(200)
  })

  it('un admin sigue pudiendo', async () => {
    const res = await edit({ description: 'Otro texto' }, asMember(9, 'admin'))
    expect(res.status).toBe(200)
  })

  it('alguien que no es parte ni admin: 403', async () => {
    const res = await edit({ description: 'Otro texto' }, asMember(3))
    expect(res.status).toBe(403)
    expect(prisma.task.update).not.toHaveBeenCalled()
  })

  it('una tarea propia (createdById null) no la edita otro miembro', async () => {
    prisma.task.findFirst.mockResolvedValue(makeTask({ userId: 2, createdById: null }))
    const res = await edit({ description: 'Otro texto' }, asMember(3))
    expect(res.status).toBe(403)
  })

  it('vía MCP, el agente de quien delegó NO (solo tareas de su dueño)', async () => {
    asMember(1)
    const res = await edit({ description: 'Otro texto' }, auth({ userId: 1, mcpTokenId: 7 }))
    expect(res.status).toBe(403)
  })
})

describe('PATCH /tasks/:id — reasignar', () => {
  it('quien delegó se la pasa a otra persona: avisa al nuevo y al responsable anterior', async () => {
    const res = await edit({ targetUserId: 3 }, asMember(1))
    expect(res.status).toBe(200)
    expect(prisma.task.update.mock.calls[0][0].data.userId).toBe(3)
    const notified = prisma.notification.create.mock.calls.map(c => c[0].data)
    expect(notified).toEqual(expect.arrayContaining([
      expect.objectContaining({ userId: 3, message: expect.stringMatching(/^te asignó una tarea/) }),
      expect.objectContaining({ userId: 2, actorId: 1, message: 'le pasó tu tarea "Enviar propuesta" a Carla' }),
    ]))
  })

  it('quien delegó se la vuelve a quedar: createdById vuelve a null y el anterior se entera', async () => {
    const res = await edit({ targetUserId: 1 }, asMember(1))
    expect(res.status).toBe(200)
    expect(prisma.task.update.mock.calls[0][0].data).toMatchObject({ userId: 1, createdById: null })
    const notified = prisma.notification.create.mock.calls.map(c => c[0].data)
    expect(notified).toEqual([expect.objectContaining({ userId: 2, message: 'se quedó con tu tarea "Enviar propuesta"' })])
  })

  it('el responsable que se la pasa él mismo no recibe aviso propio', async () => {
    const res = await edit({ targetUserId: 3 }, asMember(2))
    expect(res.status).toBe(200)
    const notified = prisma.notification.create.mock.calls.map(c => c[0].data.userId)
    expect(notified).toEqual([3])
  })

  it('una tarea humana en curso no se reasigna: 409', async () => {
    prisma.task.findFirst.mockResolvedValue(makeTask({ status: 'IN_PROGRESS' }))
    const res = await edit({ targetUserId: 3 }, asMember(9, 'admin'))
    expect(res.status).toBe(409)
    expect(prisma.task.update).not.toHaveBeenCalled()
  })

  it('una tarea que todavía no aparece no avisa a nadie', async () => {
    prisma.task.findFirst.mockResolvedValue(makeTask({ scheduledFor: '2999-01-01' }))
    const res = await edit({ targetUserId: 3 }, asMember(1))
    expect(res.status).toBe(200)
    expect(prisma.notification.create).not.toHaveBeenCalled()
  })
})
