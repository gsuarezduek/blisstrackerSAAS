/**
 * Carpetas de agentes por HTTP: /api/agent-folders y el `folderId` de /api/mcp-tokens.
 * Las reglas de sincronización con el equipo están en tests/unit/agentFolders.test.js;
 * acá se fija lo de permisos (todo es del dueño) y la forma de las respuestas.
 */
jest.mock('../../src/lib/prisma', () => {
  const p = {
    workspace:       { findUnique: jest.fn() },
    workspaceMember: { findUnique: jest.fn() },
    agentFolder:     { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn() },
    mcpToken:        { findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
    projectAgent:    { findMany: jest.fn(), createMany: jest.fn(), deleteMany: jest.fn() },
    project:         { findFirst: jest.fn() },
    projectMember:   { findUnique: jest.fn() },
  }
  p.$transaction = jest.fn(fn => fn(p))
  return p
})

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')

const SECRET = process.env.JWT_SECRET
const WS = 1
const ME = 7

function call(method, url, body) {
  const token = jwt.sign({ userId: ME, workspaceId: WS, role: 'member', isSuperAdmin: false, name: 'Yo', email: 'yo@a.com' }, SECRET)
  const r = request(app)[method](url).set('Authorization', `Bearer ${token}`).set('X-Workspace', 'bliss')
  return body ? r.send(body) : r
}

const folderRow = (over = {}) => ({
  id: 50, workspaceId: WS, userId: ME, name: 'SEO', projectId: null, sortOrder: 0, archivedAt: null,
  createdAt: new Date('2026-12-01'), project: null, _count: { agents: 0 }, ...over,
})

beforeEach(() => {
  jest.clearAllMocks()
  prisma.workspace.findUnique.mockResolvedValue({ id: WS, slug: 'bliss', status: 'active', name: 'Bliss' })
  prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: WS, userId: ME, role: 'member', active: true })
  prisma.projectAgent.findMany.mockResolvedValue([])
  prisma.projectAgent.deleteMany.mockResolvedValue({ count: 0 })
})

describe('GET /api/agent-folders', () => {
  it('trae solo mis carpetas, con agentes vivos y cuántos están en el equipo por la carpeta', async () => {
    prisma.agentFolder.findMany.mockResolvedValue([
      folderRow({ id: 50, projectId: 3, project: { id: 3, name: 'Cliente X', active: true }, _count: { agents: 2 } }),
      folderRow({ id: 51, name: 'Sueltos' }),
    ])
    prisma.projectAgent.findMany.mockResolvedValue([
      { projectId: 3, agent: { folderId: 50 } },
      { projectId: 9, agent: { folderId: 50 } }, // otro proyecto: no cuenta
    ])

    const res = await call('get', '/api/agent-folders')

    expect(res.status).toBe(200)
    const q = prisma.agentFolder.findMany.mock.calls[0][0]
    expect(q.where).toEqual({ workspaceId: WS, userId: ME })
    expect(q.include._count).toEqual({ select: { agents: { where: { revokedAt: null } } } })
    expect(res.body[0]).toMatchObject({
      id: 50, name: 'SEO', projectId: 3, project: { id: 3, name: 'Cliente X', active: true },
      agentCount: 2, viaFolderCount: 1, archivedAt: null,
    })
    expect(res.body[1]).toMatchObject({ id: 51, agentCount: 0, viaFolderCount: 0, project: null })
  })
})

describe('POST /api/agent-folders', () => {
  it('vinculada a un proyecto donde no estoy → 403 y no se crea', async () => {
    prisma.project.findFirst.mockResolvedValue({ id: 3, name: 'Cliente X', active: true })
    prisma.projectMember.findUnique.mockResolvedValue(null)

    const res = await call('post', '/api/agent-folders', { projectId: 3 })

    expect(res.status).toBe(403)
    expect(res.body.code).toBe('FOLDER_LINK_FORBIDDEN')
    expect(prisma.agentFolder.create).not.toHaveBeenCalled()
  })

  it('vinculada a un proyecto donde estoy: toma su nombre y va al final', async () => {
    prisma.project.findFirst.mockResolvedValue({ id: 3, name: 'Cliente X', active: true })
    prisma.projectMember.findUnique.mockResolvedValue({ projectId: 3, userId: ME })
    prisma.agentFolder.findMany
      .mockResolvedValueOnce([]) // unicidad
      .mockResolvedValueOnce([folderRow({ id: 52, name: 'Cliente X', projectId: 3, sortOrder: 4 })]) // respuesta
    prisma.agentFolder.findFirst.mockResolvedValue({ sortOrder: 3 })
    prisma.agentFolder.create.mockResolvedValue({ id: 52 })

    const res = await call('post', '/api/agent-folders', { projectId: 3 })

    expect(res.status).toBe(201)
    expect(prisma.agentFolder.create).toHaveBeenCalledWith({
      data: { workspaceId: WS, userId: ME, name: 'Cliente X', projectId: 3, sortOrder: 4 },
    })
    expect(res.body).toMatchObject({ id: 52, name: 'Cliente X', projectId: 3 })
  })

  it('nombre repetido → 409; sin nombre ni proyecto → 400', async () => {
    prisma.agentFolder.findMany.mockResolvedValue([{ id: 1, name: 'SEO', projectId: null }])
    expect((await call('post', '/api/agent-folders', { name: ' seo ' })).status).toBe(409)
    expect((await call('post', '/api/agent-folders', { name: '   ' })).status).toBe(400)
    expect(prisma.agentFolder.create).not.toHaveBeenCalled()
  })
})

describe('PATCH / DELETE /api/agent-folders/:id', () => {
  it('una carpeta ajena → 404', async () => {
    prisma.agentFolder.findFirst.mockResolvedValue(null)
    expect((await call('patch', '/api/agent-folders/99', { name: 'X' })).status).toBe(404)
    expect((await call('delete', '/api/agent-folders/99')).status).toBe(404)
    expect(prisma.agentFolder.findFirst.mock.calls[0][0].where).toEqual({ id: 99, workspaceId: WS, userId: ME })
  })

  it('vincular a un proyecto donde no estoy → 403', async () => {
    prisma.agentFolder.findFirst.mockResolvedValue(folderRow())
    prisma.project.findFirst.mockResolvedValue({ id: 3, name: 'Cliente X', active: true })
    prisma.projectMember.findUnique.mockResolvedValue(null)

    const res = await call('patch', '/api/agent-folders/50', { projectId: 3 })

    expect(res.status).toBe(403)
    expect(prisma.agentFolder.update).not.toHaveBeenCalled()
  })

  it('borrar informa cuántos agentes dejaron el equipo', async () => {
    prisma.agentFolder.findFirst.mockResolvedValue(folderRow({ projectId: 3 }))
    prisma.mcpToken.findMany.mockResolvedValue([{ id: 2 }, { id: 5 }])
    prisma.projectAgent.deleteMany.mockResolvedValue({ count: 2 })

    const res = await call('delete', '/api/agent-folders/50')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, removedFromTeam: 2 })
  })
})

describe('/api/mcp-tokens y las carpetas', () => {
  it('GET trae folderId, folder, identidad y lo de compartir (al dueño, aunque esté apagado)', async () => {
    prisma.mcpToken.findMany.mockResolvedValue([])
    await call('get', '/api/mcp-tokens')
    const select = prisma.mcpToken.findMany.mock.calls[0][0].select
    expect(select).toMatchObject({
      folderId: true,
      folder: { select: { id: true, name: true, projectId: true, archivedAt: true } },
      color: true, teamRole: true, description: true,
      shareable: true, shareUrl: true,
    })
  })

  it('PATCH { folderId } de un agente ajeno → 404 y no se mueve', async () => {
    prisma.mcpToken.findUnique.mockResolvedValue({ id: 2, userId: 999, workspaceId: WS })
    const res = await call('patch', '/api/mcp-tokens/2', { folderId: 50 })
    expect(res.status).toBe(404)
    expect(prisma.mcpToken.updateMany).not.toHaveBeenCalled()
  })

  it('PATCH { folderId } de uno propio lo mueve (y entra al equipo del proyecto vinculado)', async () => {
    prisma.mcpToken.findUnique.mockResolvedValue({ id: 2, userId: ME, workspaceId: WS })
    prisma.agentFolder.findFirst.mockResolvedValue(folderRow({ projectId: 3 }))
    prisma.mcpToken.findMany.mockImplementation(({ where }) => Promise.resolve(
      where.userId !== undefined ? [{ id: 2, folderId: null, folder: null }] : [{ id: 2 }],
    ))

    const res = await call('patch', '/api/mcp-tokens/2', { folderId: 50 })

    expect(res.status).toBe(200)
    expect(prisma.projectAgent.createMany).toHaveBeenCalledWith({
      data: [{ projectId: 3, agentId: 2, viaFolder: true }], skipDuplicates: true,
    })
    expect(prisma.mcpToken.updateMany).toHaveBeenCalledWith({ where: { id: { in: [2] } }, data: { folderId: 50 } })
  })

  it('POST con folderId: el token nace en la carpeta; con una carpeta ajena no se crea', async () => {
    prisma.agentFolder.findFirst.mockResolvedValueOnce(null)
    expect((await call('post', '/api/mcp-tokens', { label: 'SEO B', folderId: 99 })).status).toBe(404)
    expect(prisma.mcpToken.create).not.toHaveBeenCalled()

    prisma.agentFolder.findFirst.mockResolvedValue(folderRow())
    prisma.mcpToken.create.mockResolvedValue({ id: 8, label: 'SEO B' })
    prisma.mcpToken.findMany.mockResolvedValue([{ id: 8, folderId: null, folder: null }])
    prisma.mcpToken.findUnique.mockResolvedValue({ id: 8, label: 'SEO B', folderId: 50 })

    const res = await call('post', '/api/mcp-tokens', { label: 'SEO B', folderId: 50 })

    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ id: 8, folderId: 50, token: expect.any(String) })
    expect(prisma.mcpToken.updateMany).toHaveBeenCalledWith({ where: { id: { in: [8] } }, data: { folderId: 50 } })
  })
})
