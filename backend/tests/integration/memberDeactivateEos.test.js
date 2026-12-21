// Desactivar a alguien y lo que tiene a cargo en EOS. Antes la desactivación reasignaba
// las tareas pero no tocaba EOS, y como EOS resuelve responsables contra los miembros
// activos, sus rocas, asuntos, to-dos, métricas y puestos quedaban "sin responsable"
// sin que nadie lo decidiera. Ver lib/eosOwnership.js.

jest.mock('../../src/lib/prisma', () => {
  const m = () => ({ findMany: jest.fn(), updateMany: jest.fn() })
  const p = {
    user:               { findUnique: jest.fn() },
    workspace:          { findUnique: jest.fn() },
    workspaceMember:    { findUnique: jest.fn(), update: jest.fn() },
    task:               { updateMany: jest.fn(), update: jest.fn(), findMany: jest.fn() },
    taskSession:        { updateMany: jest.fn() },
    project:            { findMany: jest.fn() },
    projectMember:      { deleteMany: jest.fn() },
    projectAgent:       { deleteMany: jest.fn() },
    mcpToken:           { updateMany: jest.fn() },
    eOSRock:            m(),
    eOSIssue:           m(),
    eOSTodo:            m(),
    scorecardMetric:    m(),
    accountabilityNode: m(),
  }
  p.$transaction = jest.fn(async (fn) => fn(p))
  return p
})
jest.mock('../../src/controllers/billing.controller', () => ({
  ...jest.requireActual('../../src/controllers/billing.controller'),
  syncSeatsToStripe: jest.fn().mockResolvedValue(),
}))
jest.mock('../../src/services/billingTier.service', () => ({ reconcileWorkspaceTier: jest.fn().mockResolvedValue() }))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')

const EOS = ['eOSRock', 'eOSIssue', 'eOSTodo', 'scorecardMetric', 'accountabilityNode']
const auth = `Bearer ${jwt.sign({ userId: 1, workspaceId: 1, role: 'admin', isSuperAdmin: false, name: 'A', email: 'a@t.com' }, process.env.JWT_SECRET)}`

const members = {
  1: { workspaceId: 1, userId: 1, role: 'admin',  active: true,  extraTeamRoles: [] },
  2: { workspaceId: 1, userId: 2, role: 'member', active: true,  extraTeamRoles: [] },  // a desactivar
  3: { workspaceId: 1, userId: 3, role: 'member', active: true,  extraTeamRoles: [] },
  4: { workspaceId: 1, userId: 4, role: 'member', active: false, extraTeamRoles: [] },
}

beforeEach(() => {
  jest.clearAllMocks()
  prisma.workspace.findUnique.mockResolvedValue({ id: 1, slug: 'bliss', status: 'active', billingExempt: true, timezone: 'America/Argentina/Buenos_Aires' })
  prisma.workspaceMember.findUnique.mockImplementation(async ({ where }) => members[where.workspaceId_userId.userId] ?? null)
  prisma.workspaceMember.update.mockResolvedValue({})
  prisma.user.findUnique.mockResolvedValue({ id: 2, name: 'Bea', email: 'bea@t.com', avatar: null })
  prisma.project.findMany.mockResolvedValue([])
  prisma.task.findMany.mockResolvedValue([])
  for (const k of EOS) {
    prisma[k].findMany.mockResolvedValue([])
    prisma[k].updateMany.mockResolvedValue({ count: 0 })
  }
})

const toggle = body => request(app)
  .patch('/api/workspaces/current/members/2/toggle-active')
  .set('Authorization', auth).set('X-Workspace', 'bliss').send(body)

describe('GET /members/:id/eos-ownership', () => {
  it('lista solo lo abierto: rocas sin completar desde el trimestre actual, asuntos abiertos y to-dos sin hacer desde la semana actual', async () => {
    prisma.eOSRock.findMany.mockResolvedValue([{ id: 1, title: 'Lanzar web', quarter: '2026-Q4' }])
    prisma.scorecardMetric.findMany.mockResolvedValue([{ id: 7, name: 'Leads' }])
    prisma.accountabilityNode.findMany.mockResolvedValue([{ id: 9, seat: 'Operaciones' }])

    const res = await request(app).get('/api/workspaces/current/members/2/eos-ownership')
      .set('Authorization', auth).set('X-Workspace', 'bliss')

    expect(res.status).toBe(200)
    expect(res.body.rocks).toHaveLength(1)
    expect(res.body.metrics).toEqual([{ id: 7, title: 'Leads' }])
    expect(res.body.seats).toEqual([{ id: 9, title: 'Operaciones' }])

    const rockWhere = prisma.eOSRock.findMany.mock.calls[0][0].where
    expect(rockWhere).toMatchObject({ workspaceId: 1, ownerId: 2, status: { not: 'complete' } })
    expect(rockWhere.quarter.gte).toMatch(/^\d{4}-Q[1-4]$/)
    expect(prisma.eOSIssue.findMany.mock.calls[0][0].where).toEqual({ workspaceId: 1, ownerId: 2, status: 'open' })
    const todoWhere = prisma.eOSTodo.findMany.mock.calls[0][0].where
    expect(todoWhere).toMatchObject({ ownerId: 2, done: false })
    expect(todoWhere.week.gte).toMatch(/^\d{4}-W\d{2}$/)
  })
})

describe('PATCH toggle-active — EOS', () => {
  it('pasa todo lo abierto de EOS a la persona elegida', async () => {
    const res = await toggle({ eosReassignToUserId: 3 })
    expect(res.status).toBe(200)
    for (const k of ['eOSRock', 'eOSIssue', 'eOSTodo', 'scorecardMetric']) {
      expect(prisma[k].updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { ownerId: 3 } }))
    }
    expect(prisma.accountabilityNode.updateMany).toHaveBeenCalledWith({ where: { workspaceId: 1, userId: 2 }, data: { userId: 3 } })
  })

  it('con null lo deja sin responsable (el puesto queda vacante)', async () => {
    const res = await toggle({ eosReassignToUserId: null })
    expect(res.status).toBe(200)
    expect(prisma.eOSRock.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { ownerId: null } }))
    expect(prisma.accountabilityNode.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { userId: null } }))
  })

  it('si no se manda, EOS no se toca', async () => {
    const res = await toggle({})
    expect(res.status).toBe(200)
    for (const k of EOS) expect(prisma[k].updateMany).not.toHaveBeenCalled()
  })

  it('no acepta pasárselo a alguien inactivo ni a la misma persona', async () => {
    expect((await toggle({ eosReassignToUserId: 4 })).status).toBe(400)
    expect((await toggle({ eosReassignToUserId: 2 })).status).toBe(400)
    expect(prisma.workspaceMember.update).not.toHaveBeenCalled()
    for (const k of EOS) expect(prisma[k].updateMany).not.toHaveBeenCalled()
  })

  it('reactivar no toca EOS', async () => {
    members[2].active = false
    try {
      const res = await toggle({ eosReassignToUserId: 3 })
      expect(res.status).toBe(200)
      for (const k of EOS) expect(prisma[k].updateMany).not.toHaveBeenCalled()
    } finally { members[2].active = true }
  })
})

// Sus tareas abiertas. Antes "completar" las cerraba con un updateMany que contaba
// todo el tiempo en pausa como trabajo y dejaba la sesión abierta, y "reasignar"
// le pasaba a otra persona una sesión todavía corriendo.
describe('PATCH toggle-active — tareas abiertas', () => {
  const H = 3600 * 1000

  it('completar: cada tarea con su pausa en curso sumada y su sesión cerrada', async () => {
    const pausedAt = new Date(Date.now() - 5 * 24 * H)
    prisma.task.findMany.mockResolvedValue([
      { id: 10, status: 'PAUSED', pausedAt, startedAt: new Date(pausedAt.getTime() - 30 * 60000) },
      { id: 11, status: 'PENDING', pausedAt: null, startedAt: null },
    ])
    const res = await toggle({ taskAction: 'complete' })
    expect(res.status).toBe(200)
    const [paused, pending] = prisma.task.update.mock.calls.map(c => c[0])
    expect(paused.where).toEqual({ id: 10 })
    expect(paused.data.status).toBe('COMPLETED')
    expect(paused.data.pausedMinutes.increment).toBeGreaterThanOrEqual(5 * 24 * 60)
    expect(pending.data.startedAt).toEqual(expect.any(Date))
    expect(prisma.taskSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { taskId: 10, endedAt: null } }))
    expect(prisma.task.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'COMPLETED' }) }))
  })

  it('reasignar: pausa la que estaba en curso y le cierra la sesión antes de pasarla', async () => {
    prisma.task.findMany.mockResolvedValue([{ id: 20 }])
    const res = await toggle({ taskAction: 'reassign', reassignToUserId: 3 })
    expect(res.status).toBe(200)
    expect(prisma.task.updateMany).toHaveBeenCalledWith({ where: { id: { in: [20] } }, data: { status: 'PAUSED', pausedAt: expect.any(Date) } })
    expect(prisma.taskSession.updateMany).toHaveBeenCalledWith({ where: { taskId: { in: [20] }, endedAt: null }, data: { endedAt: expect.any(Date) } })
  })
})
