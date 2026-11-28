// GEO de un competidor — /api/marketing/projects/:id/geo/competitor-audits. Ver
// GeoCompetitorAudit en schema.prisma y "GEO de un competidor" en
// docs/claude/marketing-geo-seo.md. El análisis en sí (red + IA) está mockeado: acá se
// prueba qué URL se acepta, el candado de una corrida por proyecto y la forma de la
// comparación que se le devuelve a la UI y al agente.

jest.mock('../../src/lib/prisma', () => ({
  workspace:               { findUnique: jest.fn() },
  workspaceMember:         { findUnique: jest.fn() },
  featureFlag:             { findUnique: jest.fn() },
  project:                 { findFirst: jest.fn(), findUnique: jest.fn() },
  geoVisibilityCompetitor: { findFirst: jest.fn() },
  geoCompetitorAudit:      { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), delete: jest.fn() },
}))
jest.mock('../../src/services/geoCompetitor.service', () => ({ runCompetitorAnalysis: jest.fn() }))
jest.mock('../../src/lib/tokenBudget', () => ({
  assertTokenBudget: jest.fn(), hasTokenBudget: jest.fn(), getTokenBudget: jest.fn(),
  getMonthlyTokenUsed: jest.fn(), startOfCurrentMonth: jest.fn(),
}))

const request = require('supertest')
const jwt     = require('jsonwebtoken')
const prisma  = require('../../src/lib/prisma')
const app     = require('../../src/app')
const { runCompetitorAnalysis } = require('../../src/services/geoCompetitor.service')
const { assertTokenBudget } = require('../../src/lib/tokenBudget')

const SECRET         = process.env.JWT_SECRET
const WORKSPACE_SLUG = 'bliss'
const WORKSPACE_ID   = 1
const PROJECT_ID     = 10

const authHeader = () => `Bearer ${jwt.sign(
  { userId: 1, workspaceId: WORKSPACE_ID, role: 'member', isSuperAdmin: false, name: 'Test', email: 't@t.com' },
  SECRET,
)}`

const base = `/api/marketing/projects/${PROJECT_ID}/geo/competitor-audits`
const call = (method, path = '') => request(app)[method](base + path)
  .set('Authorization', authHeader()).set('X-Workspace', WORKSPACE_SLUG)

beforeEach(() => {
  jest.clearAllMocks()
  prisma.workspace.findUnique.mockResolvedValue({ id: WORKSPACE_ID, slug: WORKSPACE_SLUG, status: 'active', name: 'Bliss', disabledFeatureKeys: '[]', moduleAccess: null })
  prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: WORKSPACE_ID, userId: 1, role: 'member', active: true })
  prisma.featureFlag.findUnique.mockResolvedValue({ key: 'marketing', enabledGlobally: true, enabledWorkspaceIds: '[]' })
  prisma.project.findFirst.mockResolvedValue({ id: PROJECT_ID, websiteUrl: 'www.mio.com.ar' })
  prisma.project.findUnique.mockResolvedValue({ isPrivate: false, marketingEnabled: true })
  prisma.geoCompetitorAudit.findFirst.mockResolvedValue(null)
  prisma.geoCompetitorAudit.create.mockImplementation(({ data }) => Promise.resolve({ id: 5, ...data, createdAt: new Date() }))
  assertTokenBudget.mockResolvedValue()
})

describe('POST — correr la comparación', () => {
  it('con una URL pegada: la normaliza, usa el dominio como nombre y dispara el análisis', async () => {
    const res = await call('post').send({ url: 'rival.com' })
    expect(res.status).toBe(201)
    expect(res.body.auditId).toBe(5)
    expect(prisma.geoCompetitorAudit.create.mock.calls[0][0].data).toMatchObject({
      workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, url: 'https://rival.com/', competitorName: 'rival.com', createdById: 1,
    })
    await new Promise(r => setImmediate(r))
    expect(runCompetitorAnalysis).toHaveBeenCalledWith(5, expect.objectContaining({ url: 'https://rival.com/', competitorName: 'rival.com' }))
  })

  it('con un competidor de Visibilidad IA: toma su dominio y su nombre', async () => {
    prisma.geoVisibilityCompetitor.findFirst.mockResolvedValue({ id: 3, name: 'Rival SA', domain: 'rival.com' })
    const res = await call('post').send({ competitorId: 3 })
    expect(res.status).toBe(201)
    expect(prisma.geoVisibilityCompetitor.findFirst.mock.calls[0][0].where).toEqual({ id: 3, projectId: PROJECT_ID, workspaceId: WORKSPACE_ID })
    expect(prisma.geoCompetitorAudit.create.mock.calls[0][0].data).toMatchObject({ url: 'https://rival.com/', competitorName: 'Rival SA' })
  })

  it('un competidor sin dominio cargado es 400 y pide la URL', async () => {
    prisma.geoVisibilityCompetitor.findFirst.mockResolvedValue({ id: 3, name: 'Rival SA', domain: null })
    const res = await call('post').send({ competitorId: 3 })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/Rival SA/)
    expect(prisma.geoCompetitorAudit.create).not.toHaveBeenCalled()
  })

  it('el sitio del propio proyecto no es un competidor (aunque cambie el www)', async () => {
    const res = await call('post').send({ url: 'https://mio.com.ar/contacto' })
    expect(res.status).toBe(400)
    expect(prisma.geoCompetitorAudit.create).not.toHaveBeenCalled()
  })

  it('sin URL válida, o con el proyecto sin URL, es 400', async () => {
    expect((await call('post').send({ url: 'no es una url' })).status).toBe(400)
    prisma.project.findFirst.mockResolvedValue({ id: PROJECT_ID, websiteUrl: null })
    expect((await call('post').send({ url: 'rival.com' })).status).toBe(400)
    expect(prisma.geoCompetitorAudit.create).not.toHaveBeenCalled()
  })

  it('una comparación en curso en el proyecto es 409 (y una colgada no traba)', async () => {
    prisma.geoCompetitorAudit.findFirst.mockResolvedValue({ id: 4 })
    const res = await call('post').send({ url: 'rival.com' })
    expect(res.status).toBe(409)
    expect(res.body.auditId).toBe(4)
    const where = prisma.geoCompetitorAudit.findFirst.mock.calls[0][0].where
    expect(where.status).toEqual({ in: ['pending', 'running'] })
    expect(where.createdAt.gte).toBeInstanceOf(Date)
  })

  it('sin presupuesto de IA es 429 y no crea nada', async () => {
    assertTokenBudget.mockRejectedValue(Object.assign(new Error('Límite'), { status: 429, code: 'TOKEN_BUDGET_EXCEEDED' }))
    const res = await call('post').send({ url: 'rival.com' })
    expect(res.status).toBe(429)
    expect(prisma.geoCompetitorAudit.create).not.toHaveBeenCalled()
  })
})

describe('GET /:auditId — la comparación', () => {
  const signals = over => ({
    pagesCrawled: 4, wordCount: 500, isNoindex: false, likelySPA: false, hasFaq: false, hasAuthor: true,
    hasDates: true, statsMatches: 2, externalLinks: 1, hasRss: false, hasOgImage: true, hasOrgSchema: true,
    hasNapInSchema: true, schemaTypes: ['Organization', 'WebSite'], hasRobotsTxt: true, blockedCitationBots: [],
    llmsTxt: false, sitemap: true, ...over,
  })
  const AUDIT = {
    id: 5, projectId: PROJECT_ID, workspaceId: WORKSPACE_ID, competitorName: 'Rival', url: 'https://rival.com/',
    status: 'completed', score: 70, citability: 80, brandAuthority: 60, eeat: 70, technical: 75, schema: 65, platforms: 70,
    findings: JSON.stringify([{ severity: 'high', title: 'Sin autoría' }]),
    rawData: JSON.stringify({
      ownUrl: 'https://www.mio.com.ar/',
      ownAudit: { id: 2, score: 60, createdAt: '2026-11-01T00:00:00.000Z', citability: 50, brandAuthority: 60, eeat: 60, technical: 70, schema: 55, platforms: 65 },
      ownSignals: signals(),
      competitorSignals: signals({ hasFaq: true, schemaTypes: ['FAQPage', 'Organization'], blockedCitationBots: ['GPTBot'] }),
      negativeSignals: [{ title: 'Autopromocional' }],
    }),
  }

  it('devuelve scores lado a lado y las señales con quién va adelante', async () => {
    prisma.geoCompetitorAudit.findFirst.mockResolvedValue(AUDIT)
    const res = await call('get', '/5')
    expect(res.status).toBe(200)
    expect(prisma.geoCompetitorAudit.findFirst.mock.calls[0][0].where).toEqual({ id: 5, projectId: PROJECT_ID, workspaceId: WORKSPACE_ID })
    expect(res.body.rawData).toBeUndefined()
    expect(res.body.comparison.scores.score).toEqual({ own: 60, competitor: 70, delta: 10 })
    const rows = Object.fromEntries(res.body.comparison.signals.rows.map(r => [r.key, r]))
    expect(rows.hasFaq).toMatchObject({ own: false, competitor: true, advantage: 'competitor' })
    expect(rows.hasFaq.task).toMatch(/preguntas frecuentes/)
    expect(rows.blockedCitationBots).toMatchObject({ own: true, competitor: false, advantage: 'own', competitorDetail: ['GPTBot'] })
    expect(res.body.comparison.signals.schemaTypes).toEqual({ both: ['Organization'], onlyOwn: ['WebSite'], onlyCompetitor: ['FAQPage'] })
    expect(res.body.ownAudit).toEqual({ id: 2, score: 60, createdAt: '2026-11-01T00:00:00.000Z' })
    expect(res.body.findings).toHaveLength(1)
  })

  it('sin diagnóstico propio, el score propio viene en null pero las señales se comparan igual', async () => {
    const raw = JSON.parse(AUDIT.rawData)
    prisma.geoCompetitorAudit.findFirst.mockResolvedValue({ ...AUDIT, rawData: JSON.stringify({ ...raw, ownAudit: null }) })
    const res = await call('get', '/5')
    expect(res.body.comparison.scores.score).toEqual({ own: null, competitor: 70, delta: null })
    expect(res.body.comparison.signals.rows.length).toBeGreaterThan(0)
  })

  it('mientras corre no hay comparación; de otro proyecto es 404', async () => {
    prisma.geoCompetitorAudit.findFirst.mockResolvedValueOnce({ ...AUDIT, status: 'running', errorMsg: 'Analizando…' })
    const running = await call('get', '/5')
    expect(running.body).toMatchObject({ status: 'running', comparison: null, errorMsg: 'Analizando…' })

    prisma.geoCompetitorAudit.findFirst.mockResolvedValueOnce(null)
    expect((await call('get', '/99')).status).toBe(404)
  })
})

describe('listar y borrar', () => {
  it('lista las del proyecto, la más nueva primero', async () => {
    prisma.geoCompetitorAudit.findMany.mockResolvedValue([])
    expect((await call('get')).status).toBe(200)
    const args = prisma.geoCompetitorAudit.findMany.mock.calls[0][0]
    expect(args.where).toEqual({ projectId: PROJECT_ID, workspaceId: WORKSPACE_ID })
    expect(args.orderBy).toEqual({ createdAt: 'desc' })
  })

  it('borra solo si es del proyecto', async () => {
    prisma.geoCompetitorAudit.findFirst.mockResolvedValueOnce({ id: 5 })
    prisma.geoCompetitorAudit.delete.mockResolvedValue({})
    expect((await call('delete', '/5')).status).toBe(200)
    expect(prisma.geoCompetitorAudit.delete).toHaveBeenCalledWith({ where: { id: 5 } })

    prisma.geoCompetitorAudit.findFirst.mockResolvedValueOnce(null)
    expect((await call('delete', '/6')).status).toBe(404)
  })
})
