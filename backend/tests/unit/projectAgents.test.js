/**
 * Agentes IA en el equipo de un proyecto (ProjectAgent), por el PUT /:id de admin.
 *
 * La lista que llega en el body ES el equipo, pero se aplica como diff (ver
 * services/projectTeam.service.js): se borra solo lo que salió y se crea solo lo que
 * entró. Y se valida lo que entra: los ids vienen del body, así que un agente de otro
 * workspace o ya revocado tiene que quedar afuera.
 */
jest.mock('../../src/lib/prisma', () => ({
  project:       { findFirst: jest.fn(), update: jest.fn(), findUnique: jest.fn() },
  task:          { findMany: jest.fn(), count: jest.fn() },
  projectMember: { findMany: jest.fn(), deleteMany: jest.fn(), createMany: jest.fn() },
  projectAgent:  { findMany: jest.fn(), deleteMany: jest.fn(), createMany: jest.fn() },
  projectService:{ deleteMany: jest.fn() },
  workspaceMember: { findMany: jest.fn() },
  mcpToken:      { findMany: jest.fn() },
  agentFolder:     { updateMany: jest.fn() },
  notification:  { createMany: jest.fn() },
  $transaction:  jest.fn(ops => Promise.all(ops)),
}))

const prisma = require('../../src/lib/prisma')
const { update } = require('../../src/controllers/projects/projects.controller')
const { includeDetails } = require('../../src/controllers/projects/_shared')
const { projectTasks } = require('../../src/controllers/projects/projectTasks.controller')

function mkRes() {
  const res = { statusCode: 200, body: undefined }
  res.status = jest.fn(c => { res.statusCode = c; return res })
  res.json = jest.fn(b => { res.body = b; return res })
  return res
}

function mkReq(body) {
  return { params: { id: '3' }, body, user: { userId: 7 }, workspace: { id: 1 } }
}

const next = jest.fn()

beforeEach(() => {
  jest.clearAllMocks()
  prisma.project.findFirst.mockResolvedValue({ id: 3 })
  prisma.project.update.mockResolvedValue({ id: 3, name: 'Bliss', agents: [] })
  prisma.projectAgent.findMany.mockResolvedValue([])
  prisma.projectMember.findMany.mockResolvedValue([])
})

it('aplica la lista como diff: borra lo que salió y crea solo lo nuevo', async () => {
  prisma.projectAgent.findMany.mockResolvedValue([{ agentId: 2 }, { agentId: 8 }])
  prisma.mcpToken.findMany.mockResolvedValue([{ id: 5 }])
  await update(mkReq({ agentIds: [2, 5] }), mkRes(), next)

  expect(prisma.projectAgent.deleteMany).toHaveBeenCalledWith({ where: { projectId: 3, agentId: { in: [8] } } })
  expect(prisma.projectAgent.createMany).toHaveBeenCalledWith({
    data: [{ projectId: 3, agentId: 5 }], skipDuplicates: true,
  })
  // El 2 ya estaba: ni se valida de nuevo ni se recrea.
  expect(prisma.mcpToken.findMany.mock.calls[0][0].where.id).toEqual({ in: [5] })
  // Las escrituras del equipo van antes del update, en la misma transacción.
  expect(prisma.$transaction).toHaveBeenCalled()
})

it('el "equipo actual" que se compara son los agentes vivos: los revocados no se borran', async () => {
  await update(mkReq({ agentIds: [] }), mkRes(), next)
  expect(prisma.projectAgent.findMany.mock.calls[0][0].where).toEqual({ projectId: 3, agent: { revokedAt: null } })
})

it('un array vacío saca a todos los agentes vivos', async () => {
  prisma.projectAgent.findMany.mockResolvedValue([{ agentId: 2 }])
  await update(mkReq({ agentIds: [] }), mkRes(), next)
  expect(prisma.projectAgent.deleteMany).toHaveBeenCalledWith({ where: { projectId: 3, agentId: { in: [2] } } })
  expect(prisma.projectAgent.createMany).not.toHaveBeenCalled()
  // Sin ids nuevos no hace falta ir a buscar nada a la base.
  expect(prisma.mcpToken.findMany).not.toHaveBeenCalled()
})

it('descarta los ids que no son agentes vivos de ESTE workspace', async () => {
  // La base solo devuelve el 2: el 9999 no existe y el 4 es de otro workspace.
  prisma.mcpToken.findMany.mockResolvedValue([{ id: 2 }])
  await update(mkReq({ agentIds: [2, 4, 9999] }), mkRes(), next)

  expect(prisma.mcpToken.findMany.mock.calls[0][0].where).toEqual({
    id: { in: [2, 4, 9999] }, workspaceId: 1, revokedAt: null,
  })
  expect(prisma.projectAgent.createMany).toHaveBeenCalledWith({
    data: [{ projectId: 3, agentId: 2 }], skipDuplicates: true,
  })
})

it('deduplica y descarta basura del body', async () => {
  prisma.mcpToken.findMany.mockResolvedValue([{ id: 2 }])
  await update(mkReq({ agentIds: [2, 2, 'x', null] }), mkRes(), next)
  expect(prisma.mcpToken.findMany.mock.calls[0][0].where.id).toEqual({ in: [2] })
})

it('sin agentIds en el body no toca los agentes del proyecto', async () => {
  // Una clave ausente significa "no la toques", igual que el resto del endpoint.
  await update(mkReq({ name: 'Otro nombre' }), mkRes(), next)
  expect(prisma.projectAgent.findMany).not.toHaveBeenCalled()
  expect(prisma.projectAgent.deleteMany).not.toHaveBeenCalled()
  expect(prisma.projectAgent.createMany).not.toHaveBeenCalled()
})

it('no notifica a nadie por sumar un agente', async () => {
  // Un agente no tiene campana: se entera por whoami la próxima vez que se conecte.
  prisma.mcpToken.findMany.mockResolvedValue([{ id: 2 }])
  await update(mkReq({ agentIds: [2] }), mkRes(), next)
  expect(prisma.notification.createMany).not.toHaveBeenCalled()
})

// Revocar un agente NO le borra sus ProjectAgent, a propósito: su ficha sigue mostrando
// dónde trabajó. Por eso el filtro tiene que estar del lado de la LECTURA — y la
// validación del alta (`revokedAt: null` arriba) no alcanza, porque solo cubre el alta.
//
// Sin esto un agente dado de baja seguía apareciendo en el equipo del proyecto mientras
// desaparecía del roster, así que el primer guardado del equipo —que se arma con el
// roster— lo borraba en silencio. El filtro, además, arregla las filas que ya están en
// la base, que un borrado al revocar no habría tocado.
describe('un agente revocado sale del equipo del proyecto', () => {
  it('el include compartido de la ficha lo filtra', () => {
    expect(includeDetails.agents.where).toEqual({ agent: { revokedAt: null } })
  })

  it('la pestaña Tareas, que tiene su propio select, también', async () => {
    prisma.project.findUnique.mockResolvedValue({ id: 3, name: 'Bliss', agents: [] })
    prisma.task.findMany.mockResolvedValue([])
    prisma.task.count.mockResolvedValue(0)
    const req = {
      params: { id: '3' }, query: {}, user: { userId: 7 },
      workspace: { id: 1, timezone: 'America/Argentina/Buenos_Aires' },
    }
    await projectTasks(req, mkRes(), next)

    expect(prisma.project.findUnique.mock.calls[0][0].select.agents.where)
      .toEqual({ agent: { revokedAt: null } })
  })
})
