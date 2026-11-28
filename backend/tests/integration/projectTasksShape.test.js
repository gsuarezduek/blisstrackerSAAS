// `GET /projects/:id/tasks` no devuelve la fila de Task: la pasa por un `shape()` campo
// por campo. Cuando ese map se olvidó de `userId`/`createdById`, el detalle
// (`TaskCommentsModal`) escondió "Completar" y la edición al responsable que abría su
// propia tarea desde la ficha del proyecto — el Dashboard no lo sufría porque devuelve
// la fila sin re-mapear. Este test fija los campos que el detalle necesita.
jest.mock('../../src/lib/prisma', () => ({
  workspace:       { findUnique: jest.fn() },
  workspaceMember: { findUnique: jest.fn() },
  project:         { findFirst: jest.fn(), findUnique: jest.fn() },
  task:            { findMany: jest.fn(), count: jest.fn() },
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')

const SECRET         = process.env.JWT_SECRET
const WORKSPACE_SLUG = 'bliss'
const WORKSPACE_ID   = 1
const PROJECT_ID     = 10

const authHeader = (userId = 7) => `Bearer ${jwt.sign(
  { userId, workspaceId: WORKSPACE_ID, role: 'member', isSuperAdmin: false, name: 'Ana', email: 'a@a.com' },
  SECRET,
)}`

const OWNER = { id: 7, name: 'Ana', avatar: null }

function mockWorkspace() {
  prisma.workspace.findUnique.mockResolvedValue({ id: WORKSPACE_ID, slug: WORKSPACE_SLUG, status: 'active', name: 'Bliss', disabledFeatureKeys: '[]', moduleAccess: null, timezone: 'America/Argentina/Buenos_Aires' })
  prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: WORKSPACE_ID, userId: 7, role: 'member', active: true })
  prisma.project.findFirst.mockResolvedValue({ id: PROJECT_ID })
  prisma.project.findUnique.mockResolvedValue({ id: PROJECT_ID, name: 'Cliente', isPrivate: false, members: [], agents: [], links: [], services: [] })
}

beforeEach(() => jest.clearAllMocks())

describe('GET /projects/:id/tasks — forma de la fila', () => {
  it('la tarea activa lleva userId y createdById, lo que el detalle usa para los permisos', async () => {
    mockWorkspace()
    prisma.task.findMany.mockResolvedValue([{
      id: 1, description: 'Diseñar banner', status: 'PENDING', projectId: PROJECT_ID,
      createdAt: new Date(), startedAt: null, pausedAt: null, pausedMinutes: 0, sessions: [],
      user: OWNER, createdById: null, createdBy: null, isAgentTask: false, agent: null, agentName: null,
      createdByAgent: null, createdByAgentName: null, recurrenceId: null,
      _count: { comments: 0, files: 2 },
    }])
    prisma.task.count.mockResolvedValue(1)

    const res = await request(app)
      .get(`/api/projects/${PROJECT_ID}/tasks`)
      .set('Authorization', authHeader())
      .set('X-Workspace', WORKSPACE_SLUG)

    expect(res.status).toBe(200)
    const task = res.body.byUser[0].tasks[0]
    expect(task.userId).toBe(OWNER.id)
    expect(task).toHaveProperty('createdById', null)
    // El badge 📎 de la fila sale de este conteo (el include lo pide filtrado a los
    // archivos listos y no borrados).
    expect(task._count.files).toBe(2)
    const include = prisma.task.findMany.mock.calls[0][0].include
    expect(include._count.select.files).toEqual({ where: { file: { status: 'ready', deletedAt: null } } })
  })
})
