/**
 * Proyectos privados por caminos laterales (auditoría 2026-12, fase 2.4). Un
 * proyecto privado solo lo ven admin/owner y su equipo; estos caminos lo salteaban:
 * - editar una tarea: moverla a un privado, reasignarla adentro de uno a alguien de
 *   afuera, o avisar por @mención a cualquier miembro del workspace;
 * - seguir una tarea de un privado, y seguir viéndola en "Seguidas";
 * - los resúmenes de Marketing entre proyectos, las auditorías GEO, los pendientes
 *   y el estado de un refresco masivo pedido por otra persona.
 */
jest.mock('../../src/lib/prisma', () => ({
  task:                { findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
  project:             { findFirst: jest.fn(), findUnique: jest.fn(), findMany: jest.fn() },
  projectMember:       { findUnique: jest.fn(), findMany: jest.fn() },
  workspaceMember:     { findUnique: jest.fn(), findMany: jest.fn() },
  taskFollow:          { upsert: jest.fn(), findMany: jest.fn() },
  notification:        { create: jest.fn(), createMany: jest.fn() },
  projectStar:         { findMany: jest.fn().mockResolvedValue([]) },
  geoAudit:            { findFirst: jest.fn(), findMany: jest.fn() },
  monthlyReport:       { findMany: jest.fn().mockResolvedValue([]) },
  reportFeedback:      { count: jest.fn().mockResolvedValue(0), aggregate: jest.fn().mockResolvedValue({ _avg: { rating: null } }), groupBy: jest.fn().mockResolvedValue([]) },
  marketingRefreshJob: { findFirst: jest.fn() },
}))
jest.mock('../../src/lib/socket', () => ({ emitTo: jest.fn() }))
jest.mock('../../src/services/pushNotification.service', () => ({ sendPushToUser: jest.fn().mockResolvedValue() }))
jest.mock('../../src/services/marketingPending.service', () => ({ computeWorkspacePendingSummary: jest.fn() }))

const prisma = require('../../src/lib/prisma')
const { editTask } = require('../../src/controllers/tasks/lifecycle.controller')
const { followTask, followed } = require('../../src/controllers/tasks/following.controller')
const { getReportsSummary, getReportsStats } = require('../../src/controllers/marketingSummary/reportsSummary.controller')
const { getAudit, listAudits } = require('../../src/controllers/geo.controller')
const { getWorkspacePending } = require('../../src/controllers/marketingPending.controller')
const { getRefreshStatus } = require('../../src/controllers/marketingRefresh.controller')
const { computeWorkspacePendingSummary } = require('../../src/services/marketingPending.service')

const PRIVACY = { OR: [{ isPrivate: false }, { members: { some: { userId: 2 } } }] }

function call(handler, req) {
  return new Promise((resolve, reject) => {
    const res = { statusCode: 200 }
    res.status = (c) => { res.statusCode = c; return res }
    res.json = (body) => { res.body = body; resolve(res); return res }
    Promise.resolve(handler(req, res, reject)).catch(reject)
  })
}
const memberReq = (extra = {}) => ({
  workspace: { id: 10, timezone: 'America/Argentina/Buenos_Aires' },
  workspaceMember: { role: 'member' },
  user: { userId: 2, name: 'Beto' },
  params: {}, query: {}, body: {},
  ...extra,
})
const adminReq = (extra = {}) => memberReq({ workspaceMember: { role: 'admin' }, ...extra })

beforeEach(() => jest.clearAllMocks())

describe('editTask', () => {
  const TASK = { id: 1, userId: 2, projectId: 5, description: 'Hola', status: 'PENDING', scheduledFor: null, recurrenceId: null, isAgentTask: false }

  test('no mueve una tarea a un proyecto privado del que no es parte', async () => {
    prisma.task.findFirst.mockResolvedValue(TASK)
    prisma.project.findFirst.mockResolvedValue({ id: 9, isPrivate: true })
    prisma.projectMember.findUnique.mockResolvedValue(null)
    const res = await call(editTask, memberReq({ params: { id: '1' }, body: { projectId: 9 } }))
    expect(res.statusCode).toBe(403)
    expect(res.body.code).toBe('PROJECT_PRIVATE')
    expect(prisma.task.update).not.toHaveBeenCalled()
  })

  test('no reasigna adentro de un privado a alguien de afuera del equipo', async () => {
    prisma.task.findFirst.mockResolvedValue(TASK)
    prisma.project.findUnique.mockResolvedValue({ id: 5, isPrivate: true })
    prisma.workspaceMember.findUnique.mockResolvedValue({ active: true })
    prisma.projectMember.findUnique.mockImplementation(async ({ where }) => (
      where.projectId_userId.userId === 2 ? { id: 1 } : null
    ))
    const res = await call(editTask, memberReq({ params: { id: '1' }, body: { targetUserId: 7 } }))
    expect(res.statusCode).toBe(400)
    expect(prisma.task.update).not.toHaveBeenCalled()
  })

  test('en un privado, las @menciones nuevas solo resuelven contra su equipo y admins', async () => {
    prisma.task.findFirst.mockResolvedValue(TASK)
    prisma.project.findUnique.mockResolvedValue({ id: 5, isPrivate: true })
    prisma.projectMember.findMany.mockResolvedValue([{ userId: 2 }, { userId: 3 }])
    prisma.workspaceMember.findMany.mockResolvedValue([])
    prisma.task.findUnique.mockResolvedValue(TASK)
    const res = await call(editTask, memberReq({ params: { id: '1' }, body: { description: 'Hola @Caro' } }))
    expect(res.statusCode).toBe(200)
    expect(prisma.workspaceMember.findMany.mock.calls[0][0].where).toEqual({
      workspaceId: 10, active: true,
      OR: [{ role: { in: ['admin', 'owner'] } }, { userId: { in: [2, 3] } }],
    })
  })

  test('en un proyecto común, las menciones siguen abiertas a todo el workspace', async () => {
    prisma.task.findFirst.mockResolvedValue(TASK)
    prisma.project.findUnique.mockResolvedValue({ id: 5, isPrivate: false })
    prisma.workspaceMember.findMany.mockResolvedValue([])
    prisma.task.findUnique.mockResolvedValue(TASK)
    await call(editTask, memberReq({ params: { id: '1' }, body: { description: 'Hola @Caro' } }))
    expect(prisma.workspaceMember.findMany.mock.calls[0][0].where).toEqual({ workspaceId: 10, active: true })
  })
})

describe('seguimiento', () => {
  test('no se puede seguir una tarea de un proyecto privado ajeno', async () => {
    prisma.task.findFirst.mockResolvedValue({ id: 1, projectId: 5, project: { isPrivate: true } })
    prisma.projectMember.findUnique.mockResolvedValue(null)
    const res = await call(followTask, memberReq({ params: { id: '1' } }))
    expect(res.statusCode).toBe(404)
    expect(prisma.taskFollow.upsert).not.toHaveBeenCalled()
  })

  test('"Seguidas" deja de listar las de un privado al que ya no tiene acceso', async () => {
    prisma.taskFollow.findMany.mockResolvedValue([
      { task: { id: 1, projectId: 5, project: { isPrivate: true } } },
      { task: { id: 2, projectId: 6, project: { isPrivate: false } } },
    ])
    prisma.projectMember.findMany.mockResolvedValue([])
    const res = await call(followed, memberReq())
    expect(res.body.map(t => t.id)).toEqual([2])
  })
})

describe('Marketing entre proyectos', () => {
  test('el listado de informes filtra privados para un member (y no devuelve sus tokens)', async () => {
    await call(getReportsSummary, memberReq())
    for (const [args] of prisma.monthlyReport.findMany.mock.calls) {
      expect(args.where.project).toEqual({ active: true, ...PRIVACY })
    }
  })

  test('las estadísticas de informes también, incluido el feedback', async () => {
    await call(getReportsStats, memberReq())
    expect(prisma.monthlyReport.findMany.mock.calls[0][0].where.project).toEqual({ active: true, ...PRIVACY })
    expect(prisma.reportFeedback.count.mock.calls[0][0].where.report).toEqual({ project: PRIVACY })
  })

  test('un admin ve todos los proyectos', async () => {
    await call(getReportsSummary, adminReq())
    expect(prisma.monthlyReport.findMany.mock.calls[0][0].where.project).toEqual({ active: true })
  })

  test('pendientes: solo los proyectos visibles', async () => {
    computeWorkspacePendingSummary.mockResolvedValue([{ projectId: 5 }, { projectId: 6 }])
    prisma.project.findMany.mockResolvedValue([{ id: 6 }])
    const res = await call(getWorkspacePending, memberReq())
    expect(prisma.project.findMany.mock.calls[0][0].where).toEqual({ id: { in: [5, 6] }, ...PRIVACY })
    expect(res.body.projects.map(p => p.projectId)).toEqual([6])
  })

  test('el estado de un refresco lo ve quien lo pidió o un admin', async () => {
    prisma.marketingRefreshJob.findFirst.mockResolvedValue({ id: 3, requestedByUserId: 1, results: '[]', status: 'done' })
    expect((await call(getRefreshStatus, memberReq({ params: { jobId: '3' } }))).statusCode).toBe(404)
    expect((await call(getRefreshStatus, adminReq({ params: { jobId: '3' } }))).statusCode).toBe(200)
    prisma.marketingRefreshJob.findFirst.mockResolvedValue({ id: 3, requestedByUserId: 2, results: '[]', status: 'done' })
    expect((await call(getRefreshStatus, memberReq({ params: { jobId: '3' } }))).statusCode).toBe(200)
  })
})

describe('auditorías GEO', () => {
  test('una auditoría de un proyecto privado ajeno no se encuentra', async () => {
    prisma.geoAudit.findFirst.mockResolvedValue(null)
    const res = await call(getAudit, memberReq({ params: { id: '4' } }))
    expect(res.statusCode).toBe(404)
    expect(prisma.geoAudit.findFirst.mock.calls[0][0].where).toEqual({ id: 4, workspaceId: 10, project: PRIVACY })
  })

  test('el listado y el benchmark filtran privados', async () => {
    prisma.geoAudit.findMany.mockResolvedValue([])
    await call(listAudits, memberReq())
    expect(prisma.geoAudit.findMany.mock.calls[0][0].where.project).toEqual(PRIVACY)

    prisma.project.findMany.mockResolvedValue([])
    await call(listAudits, memberReq({ query: { summary: 'true' } }))
    expect(prisma.project.findMany.mock.calls[0][0].where).toMatchObject(PRIVACY)
  })
})
