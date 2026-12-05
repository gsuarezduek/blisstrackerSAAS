/**
 * Dos caminos más a proyectos privados que encontró el inventario de la fase 2.4:
 * - El ranking de un juego de métrica de Marketing lo ve todo el workspace (y el mail
 *   de fin de juego). Mostraba seguidores, interacción o gasto en anuncios de
 *   proyectos privados: ahora no los incluye nunca.
 * - Las seis rutas `*\/auth-url` de OAuth no cuelgan de `/projects/:id`, así que no
 *   pasaban por el gate. Con el `state` firmado, el callback conectaba (o pisaba) la
 *   integración de un proyecto privado ajeno. Ahora buscan el proyecto con
 *   visibleProjectWhere.
 */
jest.mock('../../src/lib/prisma', () => ({
  project:   { findFirst: jest.fn(), findMany: jest.fn() },
  workspace: { findUnique: jest.fn().mockResolvedValue({ timezone: 'America/Argentina/Buenos_Aires' }) },
}))

const prisma = require('../../src/lib/prisma')
const { computeLeaderboard } = require('../../src/services/gamification.service')
const { getAuthUrl } = require('../../src/controllers/integrations.controller')
const { getMetaAuthUrl, getMetaAdsAuthUrl, getFacebookAuthUrl } = require('../../src/controllers/integrations.meta.controller')
const { getTikTokAuthUrl } = require('../../src/controllers/integrations.tiktok.controller')
const { getLinkedinAuthUrl } = require('../../src/controllers/integrations.linkedin.controller')

const PRIVACY = { OR: [{ isPrivate: false }, { members: { some: { userId: 2 } } }] }

function call(handler, req) {
  return new Promise((resolve, reject) => {
    const res = { statusCode: 200 }
    res.status = (c) => { res.statusCode = c; return res }
    res.json = (body) => { res.body = body; resolve(res); return res }
    res.redirect = (url) => { res.redirected = url; resolve(res); return res }
    Promise.resolve(handler(req, res, reject)).catch(reject)
  })
}
const memberReq = (query) => ({
  workspace: { id: 10, slug: 'acme' },
  workspaceMember: { role: 'member' },
  user: { userId: 2 },
  query,
})

beforeEach(() => jest.clearAllMocks())

describe('ranking de juegos de métrica', () => {
  test('no incluye proyectos privados, aunque el admin los haya elegido', async () => {
    prisma.project.findMany.mockResolvedValue([])
    await computeLeaderboard({
      scoring: 'auto_metric', workspaceId: 10,
      config: { metric: 'followers_instagram', projectIds: [5, 6] },
      startDate: new Date('2026-11-01'), endDate: new Date('2026-11-30'),
    })
    expect(prisma.project.findMany.mock.calls[0][0].where).toMatchObject({ workspaceId: 10, isPrivate: false, id: { in: [5, 6] } })
  })
})

describe('auth-url de OAuth', () => {
  const cases = [
    ['Google', getAuthUrl, { projectId: '5', type: 'google_analytics' }],
    ['Instagram', getMetaAuthUrl, { projectId: '5' }],
    ['Meta Ads', getMetaAdsAuthUrl, { projectId: '5' }],
    ['Facebook', getFacebookAuthUrl, { projectId: '5' }],
    ['TikTok', getTikTokAuthUrl, { projectId: '5' }],
  ]
  test.each(cases)('%s: un proyecto privado ajeno no se encuentra', async (_, handler, query) => {
    prisma.project.findFirst.mockResolvedValue(null)
    const res = await call(handler, memberReq(query))
    expect(res.statusCode).toBe(404)
    expect(prisma.project.findFirst.mock.calls[0][0].where).toEqual({ id: 5, workspaceId: 10, ...PRIVACY })
  })

  test('LinkedIn: mismo filtro', async () => {
    const prev = [process.env.LINKEDIN_CLIENT_ID, process.env.LINKEDIN_CLIENT_SECRET]
    process.env.LINKEDIN_CLIENT_ID = 'x'; process.env.LINKEDIN_CLIENT_SECRET = 'y'
    try {
      prisma.project.findFirst.mockResolvedValue(null)
      const res = await call(getLinkedinAuthUrl, memberReq({ projectId: '5' }))
      expect(res.statusCode).toBe(404)
      expect(prisma.project.findFirst.mock.calls[0][0].where).toEqual({ id: 5, workspaceId: 10, ...PRIVACY })
    } finally {
      process.env.LINKEDIN_CLIENT_ID = prev[0]; process.env.LINKEDIN_CLIENT_SECRET = prev[1]
      if (prev[0] === undefined) delete process.env.LINKEDIN_CLIENT_ID
      if (prev[1] === undefined) delete process.env.LINKEDIN_CLIENT_SECRET
    }
  })
})
