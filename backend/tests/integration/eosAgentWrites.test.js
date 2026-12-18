// EOS por MCP: agregar a las notas colaborativas (L10 y nota mensual del
// Scorecard) y crear asuntos/rocas/procesos con descripción en un solo paso.
jest.mock('../../src/lib/prisma', () => ({
  workspace:       { findUnique: jest.fn() },
  workspaceMember: { findUnique: jest.fn() },
  featureFlag:     { findUnique: jest.fn() },
  mcpToken:        { findUnique: jest.fn() },
  eOSIssue:        { count: jest.fn(), create: jest.fn() },
  eOSRock:         { count: jest.fn(), create: jest.fn() },
  eOSProcess:      { count: jest.fn(), create: jest.fn() },
}))
// El server colaborativo real (Hocuspocus + tiptap, ESM) no se carga en Jest: lo
// que se prueba acá es qué documento se pide y qué HTML se manda.
jest.mock('../../src/lib/collab/hocuspocusServer', () => ({ appendHtmlToDoc: jest.fn(() => Promise.resolve(2)) }))

const request = require('supertest')
const jwt = require('jsonwebtoken')
const prisma = require('../../src/lib/prisma')
const { appendHtmlToDoc } = require('../../src/lib/collab/hocuspocusServer')
const app = require('../../src/app')

function req(method, url, { agent = false, role = 'admin', agentName } = {}) {
  const token = jwt.sign({
    userId: 1, workspaceId: 7, role, isSuperAdmin: false, name: 'Ana', email: 'a@t.com',
    ...(agent ? { mcpTokenId: 55 } : {}),
    ...(agentName ? { mcpAgentName: agentName } : {}),
  }, process.env.JWT_SECRET)
  return request(app)[method](url).set('Authorization', `Bearer ${token}`).set('X-Workspace', 'bliss')
}

beforeEach(() => {
  jest.clearAllMocks()
  appendHtmlToDoc.mockResolvedValue(2)
  prisma.workspace.findUnique.mockResolvedValue({ id: 7, slug: 'bliss', status: 'active', name: 'B', timezone: 'America/Argentina/Buenos_Aires', disabledFeatureKeys: '[]' })
  prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: 7, userId: 1, role: 'admin', active: true })
  prisma.featureFlag.findUnique.mockImplementation(({ where }) => Promise.resolve({ key: where.key, enabledGlobally: true, enabledWorkspaceIds: '[]' }))
  prisma.mcpToken.findUnique.mockResolvedValue({ label: 'Grok Operaciones' })
})

describe('POST /api/eos/traction/meetings/:week/notes', () => {
  it('un agente agrega al doc de la semana de SU workspace, firmado', async () => {
    const res = await req('post', '/api/eos/traction/meetings/2026-W49/notes', { agent: true }).send({ content: 'Decisiones:\n- subir precios' })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, blocksAdded: 2 })
    const [docKey, workspaceId, html] = appendHtmlToDoc.mock.calls[0]
    expect(docKey).toBe('eosMeeting:7:2026-W49')
    expect(workspaceId).toBe(7)
    expect(html).toMatch(/^<p><em>Agregado por Grok Operaciones \(agente IA\) · .+<\/em><\/p>/)
    // Texto plano → párrafo escapado, con el salto de línea como <br>.
    expect(html).toContain('<p>Decisiones:<br>- subir precios</p>')
  })

  it('con nombre declarado firma con ese nombre (y lo escapa)', async () => {
    await req('post', '/api/eos/traction/meetings/2026-W49/notes', { agent: true, agentName: 'Bot <Ops>' }).send({ content: '<p>Acta</p>' })
    const html = appendHtmlToDoc.mock.calls[0][2]
    expect(html).toContain('Agregado por Bot &lt;Ops&gt; (agente IA)')
    expect(html).toContain('<p>Acta</p>')
    expect(prisma.mcpToken.findUnique).not.toHaveBeenCalled()
  })

  it('una persona (sin agente) agrega sin firma', async () => {
    await req('post', '/api/eos/traction/meetings/2026-W49/notes').send({ content: '<p>Hola</p>' })
    expect(appendHtmlToDoc.mock.calls[0][2]).toBe('<p>Hola</p>')
  })

  it('valida semana y contenido', async () => {
    expect((await req('post', '/api/eos/traction/meetings/2026-49/notes').send({ content: 'x' })).status).toBe(400)
    expect((await req('post', '/api/eos/traction/meetings/2026-W49/notes').send({ content: '   ' })).status).toBe(400)
    expect((await req('post', '/api/eos/traction/meetings/2026-W49/notes').send({})).status).toBe(400)
    expect(appendHtmlToDoc).not.toHaveBeenCalled()
  })

  it('si el editor no puede mostrar nada de lo que vino, 400', async () => {
    appendHtmlToDoc.mockResolvedValue(0)
    const res = await req('post', '/api/eos/traction/meetings/2026-W49/notes').send({ content: '<script>x</script>' })
    expect(res.status).toBe(400)
  })

  it('un member no puede (EOS es solo admin/owner)', async () => {
    prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: 7, userId: 1, role: 'member', active: true })
    const res = await req('post', '/api/eos/traction/meetings/2026-W49/notes', { role: 'member', agent: true }).send({ content: 'x' })
    expect(res.status).toBe(403)
    expect(appendHtmlToDoc).not.toHaveBeenCalled()
  })
})

describe('POST /api/eos/scorecard/notes/:period', () => {
  it('agrega a la nota del mes del propio workspace', async () => {
    const res = await req('post', '/api/eos/scorecard/notes/2026-11', { agent: true }).send({ content: 'Análisis del mes' })
    expect(res.status).toBe(200)
    expect(appendHtmlToDoc.mock.calls[0][0]).toBe('scorecardNote:7:2026-11')
  })

  it('rechaza un período que no es un mes', async () => {
    expect((await req('post', '/api/eos/scorecard/notes/2026-W49').send({ content: 'x' })).status).toBe(400)
  })
})

describe('alta con descripción en un solo paso', () => {
  it('asunto', async () => {
    prisma.eOSIssue.count.mockResolvedValue(0)
    prisma.eOSIssue.create.mockImplementation(({ data }) => Promise.resolve({ id: 1, ...data }))
    const res = await req('post', '/api/eos/issues').send({ title: 'Churn de clientes', description: '  3 bajas en noviembre  ' })
    expect(res.status).toBe(201)
    expect(prisma.eOSIssue.create.mock.calls[0][0].data.description).toBe('3 bajas en noviembre')
  })

  it('roca', async () => {
    prisma.eOSRock.count.mockResolvedValue(0)
    prisma.eOSRock.create.mockImplementation(({ data }) => Promise.resolve({ id: 1, ...data }))
    await req('post', '/api/eos/traction/rocks').send({ title: 'Lanzar SEO', quarter: '2026-Q4', description: '3 clientes firmados' })
    expect(prisma.eOSRock.create.mock.calls[0][0].data.description).toBe('<p>3 clientes firmados</p>')
  })

  it('proceso (sin descripción queda null, como antes)', async () => {
    prisma.eOSProcess.count.mockResolvedValue(0)
    prisma.eOSProcess.create.mockImplementation(({ data }) => Promise.resolve({ id: 1, steps: [], ...data }))
    await req('post', '/api/eos/processes').send({ name: 'Onboarding de cliente' })
    expect(prisma.eOSProcess.create.mock.calls[0][0].data.description).toBeNull()
  })
})
