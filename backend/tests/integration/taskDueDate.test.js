// Fecha límite de una tarea (Task.dueDate): alta, edición general y el endpoint propio
// PATCH /tasks/:id/due-date, que además del responsable deja actuar a quien delegó.
// Criterio en lib/taskDueDate.js.

jest.mock('../../src/lib/prisma', () => {
  const m = {
    workspace:       { findUnique: jest.fn() },
    workspaceMember: { findUnique: jest.fn(), findMany: jest.fn() },
    project:         { findFirst: jest.fn(), findUnique: jest.fn() },
    task: {
      findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(),
      create: jest.fn(), update: jest.fn(), updateMany: jest.fn(),
    },
    taskRecurrence: { create: jest.fn(), update: jest.fn() },
    workDay:        { findUnique: jest.fn(), create: jest.fn() },
    notification:   { create: jest.fn(), createMany: jest.fn() },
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
const day = n => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: TZ })
const TODAY     = day(0)
const YESTERDAY = day(-1)
const IN_3      = day(3)
const IN_7      = day(7)

function auth({ userId = 1, role = 'member', mcpTokenId } = {}) {
  return `Bearer ${jwt.sign(
    { userId, workspaceId: WORKSPACE_ID, role, isSuperAdmin: false, name: 'Ana', email: 'a@t.com', ...(mcpTokenId ? { mcpTokenId } : {}) },
    SECRET,
  )}`
}

function mockMember(userId, role = 'member') {
  const member = { workspaceId: WORKSPACE_ID, userId, role, active: true }
  prisma.workspace.findUnique.mockResolvedValue({
    id: WORKSPACE_ID, slug: WORKSPACE_SLUG, status: 'active', name: 'Bliss', timezone: TZ, members: [member],
  })
  prisma.workspaceMember.findUnique.mockResolvedValue(member)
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
  mockMember(1)
  prisma.project.findFirst.mockResolvedValue({ id: 1, workspaceId: WORKSPACE_ID, active: true, isPrivate: false })
  prisma.project.findUnique.mockResolvedValue({ id: 1, isPrivate: false })
  prisma.workDay.findUnique.mockResolvedValue({ id: 10, userId: 1, workspaceId: WORKSPACE_ID, date: TODAY })
  prisma.task.create.mockImplementation(({ data }) => Promise.resolve(makeTask({ ...data, id: 99 })))
  prisma.task.update.mockImplementation(({ data }) => Promise.resolve(makeTask(data)))
  prisma.task.findUnique.mockResolvedValue(makeTask())
})

const post = (body, headers = auth()) => request(app).post('/api/tasks').set('Authorization', headers).set('X-Workspace', WORKSPACE_SLUG).send(body)
const setDue = (body, headers = auth()) => request(app).patch('/api/tasks/1/due-date').set('Authorization', headers).set('X-Workspace', WORKSPACE_SLUG).send(body)
const edit = (body, headers = auth()) => request(app).patch('/api/tasks/1').set('Authorization', headers).set('X-Workspace', WORKSPACE_SLUG).send(body)

describe('POST /tasks — dueDate', () => {
  it('guarda la fecha límite', async () => {
    const res = await post({ projectId: 1, description: 'Enviar propuesta', dueDate: IN_3 })
    expect(res.status).toBe(201)
    expect(prisma.task.create.mock.calls[0][0].data.dueDate).toBe(IN_3)
  })

  it('sin dueDate queda null', async () => {
    await post({ projectId: 1, description: 'Algo' })
    expect(prisma.task.create.mock.calls[0][0].data.dueDate).toBeNull()
  })

  it('rechaza una fecha pasada', async () => {
    const res = await post({ projectId: 1, description: 'Algo', dueDate: YESTERDAY })
    expect(res.status).toBe(400)
    expect(prisma.task.create).not.toHaveBeenCalled()
  })

  it('rechaza vencer antes de aparecer', async () => {
    const res = await post({ projectId: 1, description: 'Algo', scheduledFor: IN_7, dueDate: IN_3 })
    expect(res.status).toBe(400)
  })

  it('no se combina con una recurrencia', async () => {
    const res = await post({ projectId: 1, description: 'Algo', dueDate: IN_3, recurrence: { frequency: 'daily' } })
    expect(res.status).toBe(400)
    expect(prisma.taskRecurrence.create).not.toHaveBeenCalled()
  })
})

describe('PATCH /tasks/:id/due-date', () => {
  it('quien delegó la fija y se le avisa al responsable', async () => {
    prisma.task.findFirst.mockResolvedValue(makeTask({ userId: 2, createdById: 1 }))
    const res = await setDue({ dueDate: IN_3 })
    expect(res.status).toBe(200)
    expect(prisma.task.update.mock.calls[0][0].data).toEqual({ dueDate: IN_3 })
    expect(prisma.notification.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ userId: 2, actorId: 1, type: 'TASK_DUE_CHANGED' })],
    })
  })

  it('el responsable la cambia y se le avisa a quien delegó', async () => {
    mockMember(2)
    prisma.task.findFirst.mockResolvedValue(makeTask({ userId: 2, createdById: 1, dueDate: IN_3 }))
    const res = await setDue({ dueDate: IN_7 }, auth({ userId: 2 }))
    expect(res.status).toBe(200)
    expect(prisma.notification.createMany.mock.calls[0][0].data[0]).toMatchObject({ userId: 1, actorId: 2 })
  })

  it('null la quita', async () => {
    prisma.task.findFirst.mockResolvedValue(makeTask({ dueDate: IN_3 }))
    const res = await setDue({ dueDate: null })
    expect(res.status).toBe(200)
    expect(prisma.task.update.mock.calls[0][0].data).toEqual({ dueDate: null })
  })

  it('alguien que no es parte ni admin: 403', async () => {
    mockMember(5)
    prisma.task.findFirst.mockResolvedValue(makeTask({ userId: 2, createdById: 1 }))
    const res = await setDue({ dueDate: IN_3 }, auth({ userId: 5 }))
    expect(res.status).toBe(403)
    expect(prisma.task.update).not.toHaveBeenCalled()
  })

  it('un admin ajeno puede, y les avisa a las dos partes', async () => {
    mockMember(5, 'admin')
    prisma.task.findFirst.mockResolvedValue(makeTask({ userId: 2, createdById: 1 }))
    const res = await setDue({ dueDate: IN_3 }, auth({ userId: 5, role: 'admin' }))
    expect(res.status).toBe(200)
    expect(prisma.notification.createMany.mock.calls[0][0].data.map(n => n.userId).sort()).toEqual([1, 2])
  })

  it('vía MCP, quien delegó NO (un agente solo toca tareas de su dueño)', async () => {
    prisma.task.findFirst.mockResolvedValue(makeTask({ userId: 2, createdById: 1 }))
    const res = await setDue({ dueDate: IN_3 }, auth({ mcpTokenId: 7 }))
    expect(res.status).toBe(403)
  })

  it('una completada: 409', async () => {
    prisma.task.findFirst.mockResolvedValue(makeTask({ status: 'COMPLETED' }))
    const res = await setDue({ dueDate: IN_3 })
    expect(res.status).toBe(409)
  })

  it('sin dueDate en el body: 400', async () => {
    prisma.task.findFirst.mockResolvedValue(makeTask())
    const res = await setDue({})
    expect(res.status).toBe(400)
  })
})

describe('PATCH /tasks/:id — dueDate en la edición general', () => {
  it('el responsable la cambia junto con el texto', async () => {
    prisma.task.findFirst.mockResolvedValue(makeTask({ userId: 1, createdById: null }))
    const res = await edit({ description: 'Enviar propuesta v2', dueDate: IN_7 })
    expect(res.status).toBe(200)
    expect(prisma.task.update.mock.calls[0][0].data).toMatchObject({ description: 'Enviar propuesta v2', dueDate: IN_7 })
    // tarea propia: no hay a quién avisar
    expect(prisma.notification.createMany).not.toHaveBeenCalled()
  })

  it('una tarea vencida conserva su fecha si el modal la reenvía', async () => {
    prisma.task.findFirst.mockResolvedValue(makeTask({ userId: 1, createdById: null, dueDate: YESTERDAY }))
    const res = await edit({ description: 'Otro texto', dueDate: YESTERDAY })
    expect(res.status).toBe(200)
    expect(prisma.task.update.mock.calls[0][0].data.dueDate).toBeUndefined()
  })

  it('el responsable de una delegada la cambia y se le avisa a quien la creó', async () => {
    prisma.task.findFirst.mockResolvedValue(makeTask({ userId: 1, createdById: 4, dueDate: IN_3 }))
    const res = await edit({ dueDate: IN_7 })
    expect(res.status).toBe(200)
    expect(prisma.notification.createMany.mock.calls[0][0].data[0]).toMatchObject({ userId: 4, type: 'TASK_DUE_CHANGED' })
  })
})
