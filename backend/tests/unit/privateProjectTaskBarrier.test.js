/**
 * Barrera única para crear o asignar una tarea en un proyecto privado
 * (privateTaskError, lib/projectAccess.js). Antes solo la tenía POST /api/tasks: las
 * reuniones, "Enviar al dashboard" de Contenido, los to-dos de EOS y las acciones de
 * Ventas le dejaban a alguien de afuera del equipo una tarea que no podía abrir.
 *
 * Proyecto 5 privado. Equipo: personas 1 (quien pide) y 3. La 2 es admin del workspace
 * y no es del equipo. La 9 es de afuera.
 */
jest.mock('../../src/lib/prisma', () => ({
  project:                   { findUnique: jest.fn(), findFirst: jest.fn() },
  projectMember:             { findUnique: jest.fn() },
  workspaceMember:           { findUnique: jest.fn() },
  projectMeeting:            { findFirst: jest.fn() },
  projectMeetingParticipant: { create: jest.fn() },
  projectMeetingTodo:        { create: jest.fn(), count: jest.fn().mockResolvedValue(0), findFirst: jest.fn(), update: jest.fn() },
  eOSTodo:                   { findFirst: jest.fn() },
  eOSData:                   { findUnique: jest.fn() },
  lead:                      { findFirst: jest.fn() },
  leadAction:                { create: jest.fn(), update: jest.fn() },
  workspace:                 { findUnique: jest.fn() },
  workDay:                   { findUnique: jest.fn(), create: jest.fn() },
  task:                      { create: jest.fn(), update: jest.fn() },
  taskSession:               { updateMany: jest.fn() },
  notification:              { create: jest.fn() },
  $transaction:              jest.fn(async (ops) => Promise.all(ops)),
}))
jest.mock('../../src/lib/assertActiveMember', () => ({ assertActiveMember: jest.fn().mockResolvedValue(true) }))
jest.mock('../../src/controllers/ventas/_shared', () => ({
  LEAD_LIST_INCLUDE: {}, LEAD_DETAIL_INCLUDE: {},
  logLeadEvent: jest.fn().mockResolvedValue(), assertContactAvailable: jest.fn(),
  attachWhatsappStatus: jest.fn(), attachLastActivity: jest.fn(),
}))
jest.mock('../../src/controllers/content/_shared', () => ({
  resolveCtx: jest.fn(async () => ({ workspaceId: 10, projectId: 5, timezone: 'UTC' })),
  loadPiece: jest.fn(),
  formatPiece: jest.fn(p => p),
  emitPieceUpdated: jest.fn(),
}))

const prisma = require('../../src/lib/prisma')
const { loadPiece } = require('../../src/controllers/content/_shared')
const { privateTaskError } = require('../../src/lib/projectAccess')
const meetings = require('../../src/controllers/projectMeetings.controller')
const { sendToDashboard } = require('../../src/controllers/content/dashboard.controller')
const eos = require('../../src/controllers/eosTraction.controller')
const { addAction } = require('../../src/controllers/ventas/leads.controller')

const TEAM = new Set([1, 3])
const ADMINS = new Set([2])
const PRIVATE = { id: 5, isPrivate: true }

function req(extra = {}) {
  return {
    workspace: { id: 10, timezone: 'UTC' },
    workspaceMember: { role: 'member' },
    user: { userId: 1 },
    params: {},
    body: {},
    ...extra,
  }
}
function call(handler, r) {
  return new Promise((resolve, reject) => {
    const res = { statusCode: 200 }
    res.status = (c) => { res.statusCode = c; return res }
    res.json = (b) => { res.body = b; resolve(res); return res }
    Promise.resolve(handler(r, res, reject)).catch(reject)
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  prisma.project.findUnique.mockResolvedValue(PRIVATE)
  prisma.project.findFirst.mockResolvedValue(PRIVATE)
  prisma.projectMember.findUnique.mockImplementation(({ where }) =>
    Promise.resolve(TEAM.has(where.projectId_userId.userId) ? { id: 1 } : null))
  prisma.workspaceMember.findUnique.mockImplementation(({ where }) => {
    const userId = where.workspaceId_userId.userId
    return Promise.resolve({ active: true, role: ADMINS.has(userId) ? 'admin' : 'member' })
  })
})

describe('privateTaskError', () => {
  test('proyecto no privado: no aplica', async () => {
    expect(await privateTaskError(req(), { id: 5, isPrivate: false }, 9)).toBeNull()
  })
  test('quien pide no es del equipo: 403', async () => {
    expect(await privateTaskError(req({ user: { userId: 9 } }), PRIVATE, 9)).toMatchObject({ status: 403, code: 'PROJECT_PRIVATE' })
  })
  test('para alguien de afuera: 400', async () => {
    expect(await privateTaskError(req(), PRIVATE, 9)).toMatchObject({ status: 400, code: 'ASSIGNEE_NOT_IN_TEAM' })
  })
  test('para sí mismo, para alguien del equipo o para un admin: pasa', async () => {
    expect(await privateTaskError(req(), PRIVATE, 1)).toBeNull()
    expect(await privateTaskError(req(), PRIVATE, 3)).toBeNull()
    expect(await privateTaskError(req(), PRIVATE, 2)).toBeNull()
  })
  test('quien pide es admin: no se mira nada (igual que POST /api/tasks)', async () => {
    expect(await privateTaskError(req({ workspaceMember: { role: 'admin' }, user: { userId: 2 } }), PRIVATE, 9)).toBeNull()
  })
})

describe('reuniones del proyecto', () => {
  beforeEach(() => {
    prisma.projectMeeting.findFirst.mockResolvedValue({ id: 7, projectId: 5, startedAt: null, endedAt: null })
  })

  test('sumar como participante a alguien de afuera: 400, no se suma', async () => {
    const res = await call(meetings.addParticipant, req({ params: { id: '5', mid: '7' }, body: { userId: 9 } }))
    expect(res.statusCode).toBe(400)
    expect(prisma.projectMeetingParticipant.create).not.toHaveBeenCalled()
  })

  test('to-do nuevo con responsable de afuera: 400', async () => {
    const res = await call(meetings.createTodo, req({ params: { id: '5', mid: '7' }, body: { title: 'x', ownerId: 9 } }))
    expect(res.statusCode).toBe(400)
    expect(prisma.projectMeetingTodo.create).not.toHaveBeenCalled()
  })

  test('cambiar el responsable de un to-do a alguien de afuera: 400', async () => {
    prisma.projectMeetingTodo.findFirst.mockResolvedValue({ id: 4, ownerId: 3, meeting: { endedAt: null } })
    const res = await call(meetings.updateTodo, req({ params: { id: '5', mid: '7', tid: '4' }, body: { ownerId: 9 } }))
    expect(res.statusCode).toBe(400)
    expect(prisma.projectMeetingTodo.update).not.toHaveBeenCalled()
  })
})

describe('Contenido: Enviar al dashboard', () => {
  test('responsable de afuera: 400 y no se cierra el tramo anterior ni se crea la tarea', async () => {
    loadPiece.mockResolvedValue({ id: 30, title: 'Pieza', ownerId: 9, tasks: [{ id: 50, status: 'PAUSED' }] })
    const res = await call(sendToDashboard, req({ params: { id: '5', pid: '30' } }))
    expect(res.statusCode).toBe(400)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.task.create).not.toHaveBeenCalled()
  })
})

describe('EOS: pasar un to-do al dashboard', () => {
  test('a un proyecto privado del que no soy parte: 403', async () => {
    prisma.eOSTodo.findFirst.mockResolvedValue({ id: 8, ownerId: 3, taskId: null, title: 'x' })
    const res = await call(eos.sendTodoToDashboard, req({ user: { userId: 9 }, params: { id: '8' }, body: { projectId: 5 } }))
    expect(res.statusCode).toBe(403)
    expect(prisma.task.create).not.toHaveBeenCalled()
  })
})

describe('Ventas: acción con fecha', () => {
  beforeEach(() => {
    prisma.lead.findFirst.mockResolvedValue({ id: 40, convertedProjectId: 5, company: { name: 'Acme' } })
    prisma.workDay.findUnique.mockResolvedValue({ id: 70 })
    prisma.task.create.mockResolvedValue({ id: 80 })
    prisma.leadAction.update.mockImplementation(({ data }) => Promise.resolve({ id: 60, title: 'Llamar', ...data }))
  })
  const add = (ownerId) => {
    prisma.leadAction.create.mockResolvedValue({ id: 60, dueAt: new Date('2099-12-20T12:00:00Z'), ownerId })
    return call(addAction, req({ params: { id: '40' }, body: { title: 'Llamar', dueAt: '2099-12-20', ownerId } }))
  }

  test('responsable de afuera de un proyecto privado: la acción se guarda, sin tarea', async () => {
    const res = await add(9)
    expect(res.statusCode).toBe(201)
    expect(prisma.leadAction.create).toHaveBeenCalled()
    expect(prisma.task.create).not.toHaveBeenCalled()
  })

  test('responsable del equipo: la tarea se crea', async () => {
    const res = await add(3)
    expect(res.statusCode).toBe(201)
    expect(prisma.task.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ userId: 3, projectId: 5 }) }))
  })
})
