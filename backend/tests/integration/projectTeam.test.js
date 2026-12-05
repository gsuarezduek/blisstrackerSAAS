/**
 * PUT /api/projects/:id/team — el equipo de un proyecto lo puede editar admin/owner o
 * cualquiera que ya sea del equipo (ver "Quién edita el equipo" en docs/claude/proyectos.md).
 * Un miembro suma personas y agentes, saca agentes y puede salir él; sacar a otra
 * persona sigue siendo de admin. El criterio vive en services/projectTeam.service.js.
 */
jest.mock('../../src/lib/prisma', () => ({
  workspace:       { findUnique: jest.fn() },
  workspaceMember: { findUnique: jest.fn(), findMany: jest.fn() },
  project:         { findUnique: jest.fn(), findFirst: jest.fn() },
  projectMember:   { findUnique: jest.fn(), findMany: jest.fn(), deleteMany: jest.fn(), createMany: jest.fn() },
  projectAgent:    { findMany: jest.fn(), deleteMany: jest.fn(), createMany: jest.fn() },
  mcpToken:        { findMany: jest.fn() },
  notification:    { createMany: jest.fn() },
  $transaction:    jest.fn(ops => Promise.all(ops)),
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')

const SECRET         = process.env.JWT_SECRET
const WORKSPACE_SLUG = 'bliss'
const WORKSPACE_ID   = 1
const PROJECT_ID     = 10
const ME             = 7

function put(body) {
  const token = jwt.sign(
    { userId: ME, workspaceId: WORKSPACE_ID, role: 'member', isSuperAdmin: false, name: 'Yo', email: 'yo@a.com' },
    SECRET,
  )
  return request(app)
    .put(`/api/projects/${PROJECT_ID}/team`)
    .set('Authorization', `Bearer ${token}`)
    .set('X-Workspace', WORKSPACE_SLUG)
    .send(body)
}

// role: rol en el workspace; inTeam: si soy ProjectMember; isPrivate: del proyecto.
function setup({ role = 'member', inTeam = true, isPrivate = false, team = [ME], agents = [] } = {}) {
  prisma.workspace.findUnique.mockResolvedValue({ id: WORKSPACE_ID, slug: WORKSPACE_SLUG, status: 'active', name: 'Bliss' })
  prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: WORKSPACE_ID, userId: ME, role, active: true })
  prisma.projectMember.findUnique.mockResolvedValue(inTeam ? { projectId: PROJECT_ID, userId: ME } : null)
  prisma.projectMember.findMany.mockResolvedValue(team.map(userId => ({ userId })))
  prisma.projectAgent.findMany.mockResolvedValue(agents.map(agentId => ({ agentId })))
  prisma.project.findFirst.mockResolvedValue({ id: PROJECT_ID })
  // Dos lecturas del proyecto: el gate de privacidad (select) y la respuesta (include).
  prisma.project.findUnique.mockImplementation(args => Promise.resolve(
    args.include
      ? { id: PROJECT_ID, name: 'Cliente X', members: [], agents: [] }
      : { isPrivate, marketingEnabled: true, contenidoEnabled: true },
  ))
}

beforeEach(() => {
  jest.clearAllMocks()
})

it('un miembro del equipo suma a una persona y a un agente, y la persona recibe el aviso', async () => {
  setup()
  prisma.workspaceMember.findMany.mockResolvedValue([{ userId: 20 }])
  prisma.mcpToken.findMany.mockResolvedValue([{ id: 5 }])

  const res = await put({ memberIds: [ME, 20], agentIds: [5] })

  expect(res.status).toBe(200)
  expect(res.body).toMatchObject({ id: PROJECT_ID, name: 'Cliente X' })
  expect(prisma.workspaceMember.findMany.mock.calls[0][0].where).toEqual({
    workspaceId: WORKSPACE_ID, userId: { in: [20] }, active: true,
  })
  expect(prisma.projectMember.createMany).toHaveBeenCalledWith({
    data: [{ projectId: PROJECT_ID, userId: 20 }], skipDuplicates: true,
  })
  expect(prisma.projectAgent.createMany).toHaveBeenCalledWith({
    data: [{ projectId: PROJECT_ID, agentId: 5 }], skipDuplicates: true,
  })
  expect(prisma.projectMember.deleteMany).not.toHaveBeenCalled()
  expect(prisma.notification.createMany).toHaveBeenCalledWith({
    data: [expect.objectContaining({
      userId: 20, actorId: ME, workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, type: 'ADDED_TO_PROJECT',
      message: 'te agregó al proyecto "Cliente X"',
    })],
  })
})

it('alguien del workspace que no es del equipo recibe 403 y no se escribe nada', async () => {
  setup({ inTeam: false, team: [3] })

  const res = await put({ memberIds: [3, ME] })

  expect(res.status).toBe(403)
  expect(res.body.code).toBe('TEAM_EDIT_FORBIDDEN')
  expect(prisma.projectMember.createMany).not.toHaveBeenCalled()
  expect(prisma.$transaction).not.toHaveBeenCalled()
})

it('un admin que no es del equipo sigue pudiendo, y también sacar a otra persona', async () => {
  setup({ role: 'admin', inTeam: false, team: [3, 4] })
  prisma.workspaceMember.findMany.mockResolvedValue([{ userId: 20 }])

  const res = await put({ memberIds: [3, 20] })

  expect(res.status).toBe(200)
  expect(prisma.projectMember.deleteMany).toHaveBeenCalledWith({ where: { projectId: PROJECT_ID, userId: { in: [4] } } })
  expect(prisma.projectMember.createMany).toHaveBeenCalledWith({
    data: [{ projectId: PROJECT_ID, userId: 20 }], skipDuplicates: true,
  })
})

it('un agente de otro workspace o revocado se descarta', async () => {
  setup()
  prisma.mcpToken.findMany.mockResolvedValue([]) // la base no lo devuelve: no es vivo de este workspace

  const res = await put({ agentIds: [99] })

  expect(res.status).toBe(200)
  expect(prisma.mcpToken.findMany.mock.calls[0][0].where).toEqual({
    id: { in: [99] }, workspaceId: WORKSPACE_ID, revokedAt: null,
  })
  expect(prisma.projectAgent.createMany).not.toHaveBeenCalled()
})

it('una persona que no es miembro activo del workspace se descarta', async () => {
  setup()
  prisma.workspaceMember.findMany.mockResolvedValue([])

  const res = await put({ memberIds: [ME, 55] })

  expect(res.status).toBe(200)
  expect(prisma.projectMember.createMany).not.toHaveBeenCalled()
  expect(prisma.notification.createMany).not.toHaveBeenCalled()
})

it('en un proyecto privado, alguien de afuera recibe 403 desde el gate de privacidad', async () => {
  setup({ inTeam: false, isPrivate: true })

  const res = await put({ memberIds: [ME] })

  expect(res.status).toBe(403)
  expect(res.body.code).toBe('PROJECT_PRIVATE')
  expect(prisma.projectMember.findMany).not.toHaveBeenCalled()
})

it('en un proyecto privado, un miembro del equipo sí puede sumar', async () => {
  setup({ isPrivate: true })
  prisma.workspaceMember.findMany.mockResolvedValue([{ userId: 20 }])

  const res = await put({ memberIds: [ME, 20] })

  expect(res.status).toBe(200)
  expect(prisma.projectMember.createMany).toHaveBeenCalled()
})

describe('sacar gente siendo miembro (no admin)', () => {
  it('no puede sacar a otra persona: 403 y no se escribe nada', async () => {
    setup({ team: [ME, 3] })

    const res = await put({ memberIds: [ME] })

    expect(res.status).toBe(403)
    expect(res.body.code).toBe('TEAM_REMOVE_FORBIDDEN')
    expect(prisma.projectMember.deleteMany).not.toHaveBeenCalled()
  })

  it('sí puede salir él mismo', async () => {
    setup({ team: [ME, 3] })

    const res = await put({ memberIds: [3] })

    expect(res.status).toBe(200)
    expect(prisma.projectMember.deleteMany).toHaveBeenCalledWith({ where: { projectId: PROJECT_ID, userId: { in: [ME] } } })
  })

  it('sí puede sacar un agente', async () => {
    setup({ agents: [5, 6] })

    const res = await put({ agentIds: [6] })

    expect(res.status).toBe(200)
    expect(prisma.projectAgent.deleteMany).toHaveBeenCalledWith({ where: { projectId: PROJECT_ID, agentId: { in: [5] } } })
  })
})

it('sumarse uno mismo no genera aviso para uno mismo', async () => {
  setup({ role: 'admin', inTeam: false, team: [] })
  prisma.workspaceMember.findMany.mockResolvedValue([{ userId: ME }])

  const res = await put({ memberIds: [ME] })

  expect(res.status).toBe(200)
  expect(prisma.projectMember.createMany).toHaveBeenCalled()
  expect(prisma.notification.createMany).not.toHaveBeenCalled()
})

it('400 sin memberIds ni agentIds, o si no son listas', async () => {
  setup()
  expect((await put({})).status).toBe(400)
  expect((await put({ memberIds: 3 })).status).toBe(400)
})
