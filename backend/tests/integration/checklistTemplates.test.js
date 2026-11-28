// Plantillas de subtareas por proyecto — /api/projects/:id/checklist-templates y
// POST /api/tasks/:id/checklist/from-template. Ver ChecklistTemplate en schema.prisma:
// aplicar COPIA los pasos (no vincula), solo vale una plantilla del proyecto de la
// tarea, y borrar es de quien la creó o de un admin.

jest.mock('../../src/lib/prisma', () => ({
  workspace:         { findUnique: jest.fn() },
  workspaceMember:   { findUnique: jest.fn() },
  project:           { findFirst: jest.fn(), findUnique: jest.fn() },
  projectMember:     { findFirst: jest.fn() },
  task:              { findFirst: jest.fn() },
  checklistTemplate: {
    findMany: jest.fn(), findFirst: jest.fn(), count: jest.fn(),
    create: jest.fn(), update: jest.fn(), delete: jest.fn(),
  },
  taskChecklistItem: { findMany: jest.fn(), findFirst: jest.fn(), count: jest.fn(), createMany: jest.fn() },
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')

const SECRET         = process.env.JWT_SECRET
const WORKSPACE_SLUG = 'bliss'
const WORKSPACE_ID   = 1
const PROJECT_ID     = 10
const TZ             = 'America/Argentina/Buenos_Aires'

let role = 'member'
const authHeader = () => `Bearer ${jwt.sign(
  { userId: 7, workspaceId: WORKSPACE_ID, role, isSuperAdmin: false, name: 'Ana', email: 'a@a.com' },
  SECRET,
)}`

const TEMPLATE = {
  id: 3, projectId: PROJECT_ID, name: 'Nota de blog',
  items: JSON.stringify(['Redactar', 'Revisar', 'Publicar']),
  createdById: 8, createdBy: { id: 8, name: 'Beto' }, updatedAt: new Date(),
}

beforeEach(() => {
  jest.clearAllMocks()
  role = 'member'
  prisma.workspace.findUnique.mockImplementation(() => Promise.resolve({
    id: WORKSPACE_ID, slug: WORKSPACE_SLUG, status: 'active', name: 'Bliss', timezone: TZ,
    members: [{ workspaceId: WORKSPACE_ID, userId: 7, role, active: true }],
  }))
  prisma.workspaceMember.findUnique.mockImplementation(() => Promise.resolve({ workspaceId: WORKSPACE_ID, userId: 7, role, active: true }))
  prisma.project.findFirst.mockResolvedValue({ id: PROJECT_ID })
  prisma.project.findUnique.mockResolvedValue({ isPrivate: false, marketingEnabled: true, contenidoEnabled: true })
  prisma.checklistTemplate.findMany.mockResolvedValue([TEMPLATE])
  prisma.checklistTemplate.findFirst.mockResolvedValue(TEMPLATE)
  prisma.checklistTemplate.count.mockResolvedValue(0)
})

const tpl = (method, path = '') => request(app)[method](`/api/projects/${PROJECT_ID}/checklist-templates${path}`)
  .set('Authorization', authHeader())
  .set('X-Workspace', WORKSPACE_SLUG)

describe('plantillas del proyecto', () => {
  it('lista con los pasos ya parseados y si la puedo borrar', async () => {
    const res = await tpl('get')
    expect(res.status).toBe(200)
    expect(res.body.templates[0]).toMatchObject({ id: 3, name: 'Nota de blog', items: ['Redactar', 'Revisar', 'Publicar'], canDelete: false })
    expect(prisma.checklistTemplate.findMany.mock.calls[0][0].where).toEqual({ projectId: PROJECT_ID })
  })

  it('crea desde una lista pegada (limpia viñetas) y guarda quién la creó', async () => {
    prisma.checklistTemplate.create.mockImplementation(({ data }) => Promise.resolve({ id: 4, ...data, createdBy: { id: 7, name: 'Ana' }, updatedAt: new Date() }))
    const res = await tpl('post').send({ name: '  Posteo   semanal ', items: '- Diseñar\n- Copy\n\n[ ] Programar' })
    expect(res.status).toBe(201)
    const { data } = prisma.checklistTemplate.create.mock.calls[0][0]
    expect(data).toMatchObject({ projectId: PROJECT_ID, name: 'Posteo semanal', createdById: 7 })
    expect(JSON.parse(data.items)).toEqual(['Diseñar', 'Copy', 'Programar'])
    expect(res.body.canDelete).toBe(true)
  })

  it('rechaza sin nombre o sin pasos', async () => {
    expect((await tpl('post').send({ name: '', items: ['a'] })).status).toBe(400)
    expect((await tpl('post').send({ name: 'X', items: '  \n ' })).status).toBe(400)
    expect(prisma.checklistTemplate.create).not.toHaveBeenCalled()
  })

  it('un nombre repetido en el proyecto es 409', async () => {
    prisma.checklistTemplate.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }))
    const res = await tpl('post').send({ name: 'Nota de blog', items: ['a'] })
    expect(res.status).toBe(409)
  })

  it('respeta el tope de plantillas por proyecto', async () => {
    prisma.checklistTemplate.count.mockResolvedValue(30)
    const res = await tpl('post').send({ name: 'Otra', items: ['a'] })
    expect(res.status).toBe(400)
    expect(prisma.checklistTemplate.create).not.toHaveBeenCalled()
  })

  it('cualquier miembro edita; una plantilla de otro proyecto es 404', async () => {
    prisma.checklistTemplate.update.mockResolvedValue({ ...TEMPLATE, name: 'Nota larga' })
    expect((await tpl('patch', '/3').send({ name: 'Nota larga' })).status).toBe(200)
    expect(prisma.checklistTemplate.findFirst.mock.calls[0][0].where).toEqual({ id: 3, projectId: PROJECT_ID })

    prisma.checklistTemplate.findFirst.mockResolvedValueOnce(null)
    expect((await tpl('patch', '/99').send({ name: 'x' })).status).toBe(404)
  })

  it('borrar: no deja a un miembro que no la creó, sí a un admin', async () => {
    expect((await tpl('delete', '/3')).status).toBe(403)
    expect(prisma.checklistTemplate.delete).not.toHaveBeenCalled()

    role = 'admin'
    prisma.checklistTemplate.delete.mockResolvedValue({})
    expect((await tpl('delete', '/3')).status).toBe(200)
    expect(prisma.checklistTemplate.delete).toHaveBeenCalledWith({ where: { id: 3 } })
  })
})

describe('POST /tasks/:id/checklist/from-template — usar plantilla', () => {
  const TASK = { id: 1, userId: 7, projectId: PROJECT_ID, status: 'PENDING', project: { id: PROJECT_ID, name: 'Cliente', isPrivate: false } }
  const apply = body => request(app).post('/api/tasks/1/checklist/from-template')
    .set('Authorization', authHeader()).set('X-Workspace', WORKSPACE_SLUG).send(body)

  beforeEach(() => {
    prisma.task.findFirst.mockResolvedValue(TASK)
    prisma.taskChecklistItem.count.mockResolvedValue(1)
    prisma.taskChecklistItem.findFirst.mockResolvedValue({ order: 0 })
    prisma.taskChecklistItem.createMany.mockResolvedValue({ count: 3 })
    prisma.taskChecklistItem.findMany.mockResolvedValue([])
  })

  it('copia los pasos al final del checklist, sin tildar', async () => {
    const res = await apply({ templateId: 3 })
    expect(res.status).toBe(201)
    expect(prisma.checklistTemplate.findFirst.mock.calls[0][0].where).toEqual({ id: 3, projectId: PROJECT_ID })
    expect(prisma.taskChecklistItem.createMany.mock.calls[0][0].data).toEqual([
      { taskId: 1, text: 'Redactar', order: 1 },
      { taskId: 1, text: 'Revisar', order: 2 },
      { taskId: 1, text: 'Publicar', order: 3 },
    ])
  })

  it('una plantilla de otro proyecto no se aplica', async () => {
    prisma.checklistTemplate.findFirst.mockResolvedValueOnce(null)
    const res = await apply({ templateId: 3 })
    expect(res.status).toBe(404)
    expect(prisma.taskChecklistItem.createMany).not.toHaveBeenCalled()
  })

  it('si no entran todos los pasos no agrega ninguno', async () => {
    prisma.taskChecklistItem.count.mockResolvedValue(18)
    const res = await apply({ templateId: 3 })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/ya tiene 18/)
    expect(prisma.taskChecklistItem.createMany).not.toHaveBeenCalled()
  })

  it('sin templateId es 400', async () => {
    expect((await apply({})).status).toBe(400)
  })
})
