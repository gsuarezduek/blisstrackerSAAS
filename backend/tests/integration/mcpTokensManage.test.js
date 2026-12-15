/**
 * Gestión de agentes propios (Fase 4 de docs/plans/agentes-carpetas-y-compartir.md):
 * duplicar un agente y las acciones en bloque de la limpieza (revocar y mover varios).
 * Todo es del dueño: un agente ajeno es indistinguible de uno inexistente (404).
 */
jest.mock('../../src/lib/prisma', () => {
  const p = {
    workspace:       { findUnique: jest.fn() },
    workspaceMember: { findUnique: jest.fn() },
    agentFolder:     { findFirst: jest.fn() },
    mcpToken:        { findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn(), updateMany: jest.fn() },
    projectAgent:    { createMany: jest.fn(), deleteMany: jest.fn() },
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

function post(url, body) {
  const token = jwt.sign({ userId: ME, workspaceId: WS, role: 'member', isSuperAdmin: false, name: 'Yo', email: 'yo@a.com' }, SECRET)
  return request(app).post(url).set('Authorization', `Bearer ${token}`).set('X-Workspace', 'bliss').send(body)
}

const source = (over = {}) => ({
  id: 5, workspaceId: WS, userId: ME, label: 'SEO – Cliente A', description: 'Audita keywords',
  teamRole: 'SEO', color: 'violet', workReminderMins: 60,
  webhookUrl: 'https://hooks.example.com/a', webhookSecret: 'secreto-viejo', wakeEnabled: true,
  shareable: true, shareUrl: 'https://grok.com/share/original', folderId: null, revokedAt: null,
  lastUsedAt: new Date('2026-11-01'), ...over,
})

beforeEach(() => {
  jest.clearAllMocks()
  prisma.workspace.findUnique.mockResolvedValue({ id: WS, slug: 'bliss', status: 'active', name: 'Bliss' })
  prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: WS, userId: ME, role: 'member', active: true })
  prisma.projectAgent.deleteMany.mockResolvedValue({ count: 0 })
})

describe('POST /api/mcp-tokens/:id/duplicate', () => {
  it('copia la configuración con secret nuevo, sin el link para compartir, y revela el token una vez', async () => {
    prisma.mcpToken.findUnique
      .mockResolvedValueOnce(source())
      .mockResolvedValueOnce({ id: 9, label: 'SEO – Cliente B' })
    prisma.mcpToken.create.mockResolvedValue({ id: 9 })

    const res = await post('/api/mcp-tokens/5/duplicate', { label: 'SEO – Cliente B' })

    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ id: 9, label: 'SEO – Cliente B', token: expect.any(String) })
    const data = prisma.mcpToken.create.mock.calls[0][0].data
    expect(data).toMatchObject({
      workspaceId: WS, userId: ME, label: 'SEO – Cliente B',
      description: 'Audita keywords', teamRole: 'SEO', color: 'violet', workReminderMins: 60,
      webhookUrl: 'https://hooks.example.com/a', wakeEnabled: true, shareable: true,
    })
    expect(data.webhookSecret).toMatch(/^[0-9a-f]{64}$/)
    expect(data.webhookSecret).not.toBe('secreto-viejo')
    expect(data.shareUrl).toBeUndefined()
    expect(data.tokenHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('sin nombre usa "(copia)"; sin webhook no inventa secret', async () => {
    prisma.mcpToken.findUnique.mockResolvedValueOnce(source({ webhookUrl: null, webhookSecret: null })).mockResolvedValueOnce({ id: 9 })
    prisma.mcpToken.create.mockResolvedValue({ id: 9 })
    await post('/api/mcp-tokens/5/duplicate', {})
    const data = prisma.mcpToken.create.mock.calls[0][0].data
    expect(data.label).toBe('SEO – Cliente A (copia)')
    expect(data.webhookSecret).toBeNull()
  })

  it('nace en la carpeta elegida (y entra al equipo de su proyecto)', async () => {
    prisma.mcpToken.findUnique.mockResolvedValueOnce(source()).mockResolvedValueOnce({ id: 9, folderId: 50 })
    prisma.mcpToken.create.mockResolvedValue({ id: 9 })
    prisma.agentFolder.findFirst.mockResolvedValue({ id: 50, workspaceId: WS, userId: ME, projectId: 3, archivedAt: null })
    prisma.mcpToken.findMany.mockImplementation(({ where }) => Promise.resolve(
      where.userId !== undefined ? [{ id: 9, folderId: null, folder: null }] : [{ id: 9 }],
    ))

    const res = await post('/api/mcp-tokens/5/duplicate', { label: 'B', folderId: 50 })

    expect(res.status).toBe(201)
    expect(prisma.projectAgent.createMany).toHaveBeenCalledWith({ data: [{ projectId: 3, agentId: 9, viaFolder: true }], skipDuplicates: true })
    expect(prisma.mcpToken.updateMany).toHaveBeenCalledWith({ where: { id: { in: [9] } }, data: { folderId: 50 } })
  })

  it('un agente ajeno → 404; uno revocado → 400; ninguno crea nada', async () => {
    prisma.mcpToken.findUnique.mockResolvedValueOnce(source({ userId: 99 }))
    expect((await post('/api/mcp-tokens/5/duplicate', {})).status).toBe(404)
    prisma.mcpToken.findUnique.mockResolvedValueOnce(source({ revokedAt: new Date() }))
    expect((await post('/api/mcp-tokens/5/duplicate', {})).status).toBe(400)
    expect(prisma.mcpToken.create).not.toHaveBeenCalled()
  })
})

describe('POST /api/mcp-tokens/bulk-revoke', () => {
  it('revoca varios propios', async () => {
    prisma.mcpToken.findMany.mockResolvedValue([{ id: 2 }, { id: 3 }])
    prisma.mcpToken.updateMany.mockResolvedValue({ count: 2 })

    const res = await post('/api/mcp-tokens/bulk-revoke', { agentIds: [2, 3, 3, 'x'] })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, revoked: 2 })
    expect(prisma.mcpToken.findMany.mock.calls[0][0].where).toEqual({ id: { in: [2, 3] }, userId: ME, workspaceId: WS })
    expect(prisma.mcpToken.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [2, 3] }, revokedAt: null }, data: { revokedAt: expect.any(Date) },
    })
  })

  it('si alguno es ajeno → 404 y no revoca ninguno; sin ids → 400', async () => {
    prisma.mcpToken.findMany.mockResolvedValue([{ id: 2 }])
    expect((await post('/api/mcp-tokens/bulk-revoke', { agentIds: [2, 3] })).status).toBe(404)
    expect((await post('/api/mcp-tokens/bulk-revoke', { agentIds: [] })).status).toBe(400)
    expect(prisma.mcpToken.updateMany).not.toHaveBeenCalled()
  })
})

describe('POST /api/mcp-tokens/bulk-move', () => {
  it('mueve varios a "Sin carpeta" saliendo del equipo que les daba la carpeta', async () => {
    prisma.mcpToken.findMany.mockResolvedValue([
      { id: 2, folderId: 50, folder: { projectId: 3, archivedAt: null } },
      { id: 4, folderId: null, folder: null },
    ])

    const res = await post('/api/mcp-tokens/bulk-move', { agentIds: [2, 4], folderId: null })

    expect(res.status).toBe(200)
    expect(prisma.projectAgent.deleteMany).toHaveBeenCalledWith({ where: { projectId: 3, agentId: { in: [2] }, viaFolder: true } })
    expect(prisma.mcpToken.updateMany).toHaveBeenCalledWith({ where: { id: { in: [2, 4] } }, data: { folderId: null } })
  })

  it('sin folderId → 400; con un agente ajeno → 404', async () => {
    expect((await post('/api/mcp-tokens/bulk-move', { agentIds: [2] })).status).toBe(400)
    prisma.mcpToken.findMany.mockResolvedValue([])
    expect((await post('/api/mcp-tokens/bulk-move', { agentIds: [2], folderId: null })).status).toBe(404)
    expect(prisma.mcpToken.updateMany).not.toHaveBeenCalled()
  })
})

// La guía que reciben los agentes, para que la persona la lea en Preferencias →
// Agentes IA. Tiene que ser letra por letra lo que sirve bliss_guide.
describe('GET /api/mcp-tokens/guide', () => {
  const { INSTRUCTIONS, buildGuide, AREAS } = require('../../src/mcp/guide')
  const { tools } = require('../../src/mcp/toolCatalog')

  it('devuelve las instrucciones del handshake y cada sección tal cual las lee el agente', async () => {
    const token = jwt.sign({ userId: ME, workspaceId: WS, role: 'member', isSuperAdmin: false, name: 'Yo', email: 'yo@a.com' }, SECRET)
    const res = await request(app).get('/api/mcp-tokens/guide')
      .set('Authorization', `Bearer ${token}`).set('X-Workspace', 'bliss')
    expect(res.status).toBe(200)
    expect(res.body.instructions).toBe(INSTRUCTIONS)
    expect(res.body.sections.map(s => s.key)).toEqual([...AREAS.map(a => a.key), 'limites'])
    for (const s of res.body.sections) {
      expect(buildGuide(tools, s.key)).toBe(`# Guía de BlissTracker para agentes MCP\n\n${s.text}`)
    }
    expect(res.body.sections.find(s => s.key === 'tareas').text).toContain('## Tareas sin duplicados')
  })

  it('pide sesión', async () => {
    const res = await request(app).get('/api/mcp-tokens/guide').set('X-Workspace', 'bliss')
    expect(res.status).toBe(401)
  })
})
