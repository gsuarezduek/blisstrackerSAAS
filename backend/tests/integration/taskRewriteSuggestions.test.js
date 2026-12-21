// Coach GTD: sugerencias para reformular tareas vagas — listar, "Usar este texto"
// (renombra la tarea) y "Está bien así" (descarta). Ver tasks/rewrite.controller.js.

jest.mock('../../src/lib/prisma', () => {
  const m = {
    workspace:       { findUnique: jest.fn() },
    workspaceMember: { findUnique: jest.fn() },
    task:            { update: jest.fn() },
    taskRewriteSuggestion: { findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
  }
  m.$transaction = jest.fn(arg => (typeof arg === 'function' ? arg(m) : Promise.all(arg)))
  return m
})

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')

const SECRET = process.env.JWT_SECRET
const WS_ID  = 1
const TZ     = 'America/Argentina/Buenos_Aires'
const auth = (userId = 1) => `Bearer ${jwt.sign({ userId, workspaceId: WS_ID, role: 'member', isSuperAdmin: false, name: 'Ana', email: 'a@t.com' }, SECRET)}`

function mockMember(userId = 1) {
  const member = { workspaceId: WS_ID, userId, role: 'member', active: true }
  prisma.workspace.findUnique.mockResolvedValue({ id: WS_ID, slug: 'bliss', status: 'active', name: 'Bliss', timezone: TZ, members: [member] })
  prisma.workspaceMember.findUnique.mockResolvedValue(member)
}

const pending = (over = {}) => ({
  id: 5, taskId: 10, userId: 1, workspaceId: WS_ID, status: 'pending',
  original: 'Trabajar en la web', suggestion: 'Enviar 3 opciones de homepage',
  task: { id: 10, userId: 1, status: 'PENDING', description: 'Trabajar en la web' },
  ...over,
})

const req = (method, path) => request(app)[method](`/api/tasks${path}`).set('Authorization', auth()).set('X-Workspace', 'bliss')

beforeEach(() => {
  jest.clearAllMocks()
  mockMember()
})

describe('GET /tasks/rewrite-suggestions', () => {
  it('lista las pendientes propias de tareas abiertas y saca las que la persona ya renombró a mano', async () => {
    prisma.taskRewriteSuggestion.findMany.mockResolvedValue([
      { id: 5, taskId: 10, original: 'Trabajar en la web', suggestion: 'Enviar 3 opciones', task: { description: 'Trabajar en la web' } },
      { id: 6, taskId: 11, original: 'Demo', suggestion: 'Grabar la demo', task: { description: 'Demo del bot para Acme' } },
    ])
    const res = await req('get', '/rewrite-suggestions')
    expect(res.status).toBe(200)
    expect(res.body).toEqual([{ id: 5, taskId: 10, original: 'Trabajar en la web', suggestion: 'Enviar 3 opciones' }])
    const where = prisma.taskRewriteSuggestion.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({ userId: 1, workspaceId: WS_ID, status: 'pending', task: { userId: 1 } })
  })
})

describe('POST /tasks/rewrite-suggestions/:id/apply', () => {
  it('renombra la tarea con la sugerencia y la marca aplicada', async () => {
    prisma.taskRewriteSuggestion.findFirst.mockResolvedValue(pending())
    prisma.task.update.mockResolvedValue({ id: 10, description: 'Enviar 3 opciones de homepage' })
    prisma.taskRewriteSuggestion.update.mockResolvedValue({})

    const res = await req('post', '/rewrite-suggestions/5/apply')
    expect(res.status).toBe(200)
    expect(res.body.task).toEqual({ id: 10, description: 'Enviar 3 opciones de homepage' })
    expect(prisma.task.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 10 }, data: { description: 'Enviar 3 opciones de homepage' } }))
    expect(prisma.taskRewriteSuggestion.update).toHaveBeenCalledWith({ where: { id: 5 }, data: { status: 'applied', resolvedAt: expect.any(Date) } })
    // Solo busca entre las suyas, pendientes, de este workspace.
    expect(prisma.taskRewriteSuggestion.findFirst.mock.calls[0][0].where).toEqual({ id: 5, userId: 1, workspaceId: WS_ID, status: 'pending' })
  })

  it('404 si no es suya (o ya se resolvió) y si la tarea pasó a otra persona', async () => {
    prisma.taskRewriteSuggestion.findFirst.mockResolvedValue(null)
    expect((await req('post', '/rewrite-suggestions/5/apply')).status).toBe(404)

    prisma.taskRewriteSuggestion.findFirst.mockResolvedValue(pending({ task: { id: 10, userId: 2, status: 'PENDING', description: 'Trabajar en la web' } }))
    expect((await req('post', '/rewrite-suggestions/5/apply')).status).toBe(404)
    expect(prisma.task.update).not.toHaveBeenCalled()
  })

  it('409 si la tarea ya se completó o se renombró desde la sugerencia', async () => {
    prisma.taskRewriteSuggestion.findFirst.mockResolvedValue(pending({ task: { id: 10, userId: 1, status: 'COMPLETED', description: 'Trabajar en la web' } }))
    expect((await req('post', '/rewrite-suggestions/5/apply')).status).toBe(409)

    prisma.taskRewriteSuggestion.findFirst.mockResolvedValue(pending({ task: { id: 10, userId: 1, status: 'PENDING', description: 'Otra cosa' } }))
    expect((await req('post', '/rewrite-suggestions/5/apply')).status).toBe(409)
    expect(prisma.task.update).not.toHaveBeenCalled()
  })
})

describe('POST /tasks/rewrite-suggestions/:id/dismiss', () => {
  it('"Está bien así" la marca descartada sin tocar la tarea', async () => {
    prisma.taskRewriteSuggestion.findFirst.mockResolvedValue(pending())
    prisma.taskRewriteSuggestion.update.mockResolvedValue({})
    const res = await req('post', '/rewrite-suggestions/5/dismiss')
    expect(res.status).toBe(200)
    expect(prisma.taskRewriteSuggestion.update).toHaveBeenCalledWith({ where: { id: 5 }, data: { status: 'dismissed', resolvedAt: expect.any(Date) } })
    expect(prisma.task.update).not.toHaveBeenCalled()
  })

  it('404 si no existe o no es suya', async () => {
    prisma.taskRewriteSuggestion.findFirst.mockResolvedValue(null)
    expect((await req('post', '/rewrite-suggestions/9/dismiss')).status).toBe(404)
  })
})
