// Sesión que quedó corriendo (auditoría 5.7): el cron de medianoche marca lo que
// cierra (`autoClosed`), la pausa por inactividad corta la sesión en el último
// momento con actividad (`idleSince`) y la persona revisa al volver cuánto trabajó.
// Ver controllers/tasks/sessionReview.controller.js y pauseTask en lifecycle.controller.js.

jest.mock('../../src/lib/prisma', () => ({
  workspace:       { findUnique: jest.fn() },
  workspaceMember: { findUnique: jest.fn() },
  task:        { findFirst: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  taskSession: { findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  $transaction: jest.fn(ops => Promise.all(ops)),
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')
const { needsReview, currentMonthStart } = require('../../src/controllers/tasks/sessionReview.controller')
const { autoPauseAll } = require('../../src/lib/taskClose')

const SECRET = process.env.JWT_SECRET
const WS = 1
const auth = () => `Bearer ${jwt.sign({ userId: 1, workspaceId: WS, role: 'member', isSuperAdmin: false, name: 'T', email: 't@t.com' }, SECRET)}`
const H = 3600 * 1000

function call(method, url, body) {
  return request(app)[method](url).set('Authorization', auth()).set('X-Workspace', 'bliss').send(body)
}

beforeEach(() => {
  jest.clearAllMocks()
  prisma.workspace.findUnique.mockResolvedValue({
    id: WS, slug: 'bliss', status: 'active', name: 'Bliss', timezone: 'America/Argentina/Buenos_Aires',
    members: [{ workspaceId: WS, userId: 1, role: 'member', active: true }],
  })
  prisma.taskSession.update.mockResolvedValue({})
  prisma.taskSession.updateMany.mockResolvedValue({ count: 1 })
  prisma.task.update.mockImplementation(({ data }) => Promise.resolve({ id: 5, ...data }))
})

describe('cron de medianoche', () => {
  it('marca autoClosed las sesiones que cierra', async () => {
    prisma.task.updateMany.mockResolvedValue({ count: 2 })
    const now = new Date('2026-12-20T03:00:00Z')
    const { count } = await autoPauseAll(prisma, now)
    expect(count).toBe(2)
    expect(prisma.taskSession.updateMany).toHaveBeenCalledWith({ where: { endedAt: null }, data: { endedAt: now, autoClosed: true } })
    expect(prisma.task.updateMany).toHaveBeenCalledWith({ where: { status: 'IN_PROGRESS' }, data: { status: 'PAUSED', pausedAt: now } })
  })
})

describe('needsReview', () => {
  const at = (h) => new Date(Date.UTC(2026, 11, 18, 12) + h * H)
  it('cerrada por el sistema y de 30 min o más: sí', () => {
    expect(needsReview({ autoClosed: true, startedAt: at(0), endedAt: at(0.5) })).toBe(true)
    expect(needsReview({ autoClosed: true, startedAt: at(0), endedAt: at(0.4) })).toBe(false)
  })
  it('cerrada por la persona: solo si pasó el tope de 10 h', () => {
    expect(needsReview({ autoClosed: false, startedAt: at(0), endedAt: at(9) })).toBe(false)
    expect(needsReview({ autoClosed: false, startedAt: at(0), endedAt: at(10.5) })).toBe(true)
  })
})

describe('currentMonthStart', () => {
  it('es el 1° a las 00:00 de Buenos Aires', () => {
    expect(currentMonthStart(new Date('2026-12-20T15:00:00Z')).toISOString()).toBe('2026-12-01T03:00:00.000Z')
    // 1° de enero a las 01:00 UTC todavía es 31/12 en Buenos Aires.
    expect(currentMonthStart(new Date('2027-01-01T01:00:00Z')).toISOString()).toBe('2026-12-01T03:00:00.000Z')
  })
})

describe('GET /api/tasks/sessions/review', () => {
  it('devuelve solo las que hay que revisar, de tareas propias, humanas y de un mes abierto', async () => {
    const start = new Date(Date.now() - 20 * H)
    prisma.taskSession.findMany.mockResolvedValue([
      { id: 1, startedAt: start, endedAt: new Date(start.getTime() + 14 * H), autoClosed: true, task: { id: 5, description: 'A' } },
      { id: 2, startedAt: start, endedAt: new Date(start.getTime() + 2 * H), autoClosed: false, task: { id: 6, description: 'B' } },
    ])
    const res = await call('get', '/api/tasks/sessions/review')
    expect(res.status).toBe(200)
    expect(res.body).toHaveLength(1)
    expect(res.body[0]).toMatchObject({ id: 1, minutes: 840, countedMinutes: 600, autoClosed: true })
    const where = prisma.taskSession.findMany.mock.calls[0][0].where
    expect(where.reviewedAt).toBeNull()
    expect(where.task).toMatchObject({ userId: 1, isAgentTask: false, workDay: { workspaceId: WS } })
    expect(where.task.OR).toEqual([{ completedAt: null }, { completedAt: { gte: currentMonthStart() } }])
  })
})

describe('PATCH /api/tasks/sessions/:id/review', () => {
  const startedAt = new Date('2026-12-18T13:00:00Z')
  const session = { id: 9, taskId: 5, startedAt, endedAt: new Date('2026-12-19T03:00:00Z'), autoClosed: true }

  it('con minutos acorta la sesión y la marca revisada', async () => {
    prisma.taskSession.findFirst.mockResolvedValue(session)
    const res = await call('patch', '/api/tasks/sessions/9/review', { minutes: 150 })
    expect(res.status).toBe(200)
    const { data } = prisma.taskSession.update.mock.calls[0][0]
    expect(data.endedAt.toISOString()).toBe('2026-12-18T15:30:00.000Z')
    expect(data.reviewedAt).toBeInstanceOf(Date)
  })

  it('"estuvo bien así" solo la marca revisada (y desde ahí cuenta sin tope)', async () => {
    prisma.taskSession.findFirst.mockResolvedValue(session)
    const res = await call('patch', '/api/tasks/sessions/9/review', { keep: true })
    expect(res.status).toBe(200)
    expect(Object.keys(prisma.taskSession.update.mock.calls[0][0].data)).toEqual(['reviewedAt'])
  })

  it('rechaza más minutos que los que estuvo corriendo, negativos o no enteros', async () => {
    prisma.taskSession.findFirst.mockResolvedValue(session)
    for (const minutes of [841, -1, 1.5, '60']) {
      const res = await call('patch', '/api/tasks/sessions/9/review', { minutes })
      expect(res.status).toBe(400)
    }
    expect(prisma.taskSession.update).not.toHaveBeenCalled()
  })

  it('una sesión ajena (o de un mes cerrado) da 404', async () => {
    prisma.taskSession.findFirst.mockResolvedValue(null)
    const res = await call('patch', '/api/tasks/sessions/9/review', { minutes: 10 })
    expect(res.status).toBe(404)
    expect(prisma.taskSession.findFirst.mock.calls[0][0].where.task).toMatchObject({ userId: 1, isAgentTask: false })
  })

  it('una sesión todavía abierta no se revisa', async () => {
    prisma.taskSession.findFirst.mockResolvedValue({ ...session, endedAt: null })
    const res = await call('patch', '/api/tasks/sessions/9/review', { minutes: 10 })
    expect(res.status).toBe(400)
  })
})

describe('PATCH /api/tasks/:id/pause con idleSince', () => {
  const openedAt = new Date(Date.now() - 3 * H)
  beforeEach(() => {
    prisma.task.findFirst.mockResolvedValue({ id: 5, userId: 1, status: 'IN_PROGRESS' })
    prisma.taskSession.findFirst.mockResolvedValue({ startedAt: openedAt })
  })

  it('corta la sesión y la pausa en el último momento con actividad', async () => {
    const idleSince = new Date(Date.now() - 2 * H)
    const res = await call('patch', '/api/tasks/5/pause', { idleSince: idleSince.toISOString() })
    expect(res.status).toBe(200)
    expect(prisma.task.update.mock.calls[0][0].data.pausedAt.toISOString()).toBe(idleSince.toISOString())
    expect(prisma.taskSession.updateMany.mock.calls[0][0].data.endedAt.toISOString()).toBe(idleSince.toISOString())
  })

  it('ignora un idleSince anterior al inicio de la sesión, futuro o inválido', async () => {
    for (const idleSince of [new Date(Date.now() - 5 * H).toISOString(), new Date(Date.now() + H).toISOString(), 'cualquiera']) {
      prisma.task.update.mockClear(); prisma.taskSession.updateMany.mockClear()
      const before = Date.now()
      await call('patch', '/api/tasks/5/pause', { idleSince })
      expect(prisma.task.update.mock.calls[0][0].data.pausedAt.getTime()).toBeGreaterThanOrEqual(before)
    }
  })

  it('sin idleSince pausa ahora, como siempre', async () => {
    const before = Date.now()
    await call('patch', '/api/tasks/5/pause')
    expect(prisma.taskSession.findFirst).not.toHaveBeenCalled()
    expect(prisma.task.update.mock.calls[0][0].data.pausedAt.getTime()).toBeGreaterThanOrEqual(before)
  })
})
