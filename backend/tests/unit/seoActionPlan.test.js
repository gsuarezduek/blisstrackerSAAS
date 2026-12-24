/**
 * Plan de acción SEO (services/seoActionPlan.service.js): qué conflictos de
 * canibalización llegan a Prioridades. Lo que se fija acá es que el plan aplique los
 * mismos filtros EN LECTURA que el detalle del reporte — resueltos a mano, arreglados en
 * el sitio y búsquedas de marca —, porque el JSON guardado del reporte trae todo lo
 * detectado.
 */
jest.mock('../../src/lib/prisma', () => ({
  project:            { findFirst: jest.fn() },
  geoAudit:           { findFirst: jest.fn() },
  cannibalReport:     { findFirst: jest.fn() },
  pageSpeedResult:    { findFirst: jest.fn() },
  keywordRanking:     { findMany: jest.fn() },
  projectBrief:       { findUnique: jest.fn() },
  cannibalResolution: { findMany: jest.fn() },
  backlink:           { findMany: jest.fn() },
}))

const prisma = require('../../src/lib/prisma')
const { computeSeoActionItems } = require('../../src/services/seoActionPlan.service')

const SITE = 'https://mdzrentacar.com'

function conflict(query, extra = {}) {
  return {
    query, language: 'default', severity: 'Alta', severityScore: 80, totalImpressions: 500,
    urls: [{ url: `${SITE}/`, impressions: 300 }, { url: `${SITE}/prensa/`, impressions: 200 }],
    ...extra,
  }
}

function setup({ brandTerms = [], conflicts = [] } = {}) {
  prisma.project.findFirst.mockResolvedValue({ id: 2, name: 'MDZ', cannibalBrandTerms: JSON.stringify(brandTerms) })
  prisma.geoAudit.findFirst.mockResolvedValue(null)
  prisma.cannibalReport.findFirst.mockResolvedValue({
    id: 23, conflicts: JSON.stringify(conflicts), criticalCount: 0, warningCount: 0, createdAt: new Date(),
  })
  prisma.pageSpeedResult.findFirst.mockResolvedValue(null)
  prisma.keywordRanking.findMany.mockResolvedValue([])
  prisma.projectBrief.findUnique.mockResolvedValue(null)
  prisma.cannibalResolution.findMany.mockResolvedValue([])
  prisma.backlink.findMany.mockResolvedValue([])
}

const cannibalTitles = plan => plan.items.filter(i => i.source === 'cannibal').map(i => i.title)

describe('computeSeoActionItems — canibalización', () => {
  beforeEach(() => jest.clearAllMocks())

  it('las búsquedas de marca no entran a Prioridades, aunque estén escritas distinto que el término', async () => {
    setup({
      brandTerms: ['mdzrentacar'],
      conflicts: [conflict('mdz rent a car'), conflict('alquiler de autos aeropuerto mendoza')],
    })
    const plan = await computeSeoActionItems({ projectId: 2, workspaceId: 1 })
    expect(cannibalTitles(plan)).toEqual(['Resolver canibalización: "alquiler de autos aeropuerto mendoza"'])
    expect(plan.sources.cannibal.critical).toBe(1)
  })

  it('sin términos de marca confirmados, la búsqueda de marca sigue siendo un conflicto', async () => {
    setup({ conflicts: [conflict('mdz rent a car')] })
    const plan = await computeSeoActionItems({ projectId: 2, workspaceId: 1 })
    expect(cannibalTitles(plan)).toEqual(['Resolver canibalización: "mdz rent a car"'])
  })

  it('lo que el sitio ya resolvió tampoco entra', async () => {
    setup({ conflicts: [conflict('car rental mendoza', { live: { fixed: true, reason: 'redirige' } })] })
    const plan = await computeSeoActionItems({ projectId: 2, workspaceId: 1 })
    expect(cannibalTitles(plan)).toEqual([])
  })
})

describe('computeSeoActionItems — keywords cerca del top 3', () => {
  beforeEach(() => jest.clearAllMocks())

  const ranking = (query, over = {}) => ({
    position: 6, impressions: 800, clicks: 4, ctr: 0.005,
    topPage: `${SITE}/alquiler-autos-mendoza/`, pageCount: 1, trackedKeyword: { query }, ...over,
  })

  it('no hay ítems genéricos ni de marca; cada uno nombra la URL', async () => {
    setup({ brandTerms: ['mdzrentacar'] })
    prisma.keywordRanking.findMany.mockResolvedValue([
      ranking('mdz rent a car'),
      ranking('alquiler de autos mendoza'),
      ranking('rent a car mendoza', { ctr: 0.06, clicks: 48 }), // CTR normal: no es tarea
    ])
    const plan = await computeSeoActionItems({ projectId: 2, workspaceId: 1 })
    const kw = plan.items.filter(i => i.source === 'keywords')
    expect(kw.map(i => i.title)).toEqual(['Reescribir title y meta description de /alquiler-autos-mendoza/ para "alquiler de autos mendoza"'])
    expect(plan.items.some(i => /Empujar/.test(i.title))).toBe(false)
  })
})
