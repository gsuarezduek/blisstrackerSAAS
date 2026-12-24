/**
 * fetchTopPages (services/keywordTracking.service.js): qué URL rankea cada keyword
 * trackeada. La usa el plan de acción para decir EN QUÉ página actuar.
 */
jest.mock('../../src/lib/prisma', () => ({}))
jest.mock('../../src/lib/claude', () => ({ anthropic: {}, assertTokenBudget: jest.fn() }))
jest.mock('../../src/services/googleSearchConsole.service', () => ({ querySearchConsole: jest.fn() }))
jest.mock('../../src/services/tokenRefresh.service', () => ({ getValidAccessToken: jest.fn() }))

const { querySearchConsole } = require('../../src/services/googleSearchConsole.service')
const { fetchTopPages } = require('../../src/services/keywordTracking.service')

const SITE = 'https://mdzrentacar.com/'
const opts = over => ({ startDate: '2026-12-01', endDate: '2026-12-31', country: 'arg', projectId: 2, queries: [], ...over })

describe('fetchTopPages', () => {
  beforeEach(() => jest.clearAllMocks())

  it('elige la URL con más impresiones y cuenta en cuántas apareció', async () => {
    querySearchConsole.mockResolvedValue([
      { keys: ['alquiler de autos mendoza', `${SITE}alquiler/`], impressions: 300 },
      { keys: ['alquiler de autos mendoza', SITE],               impressions: 500 },
      { keys: ['rent a car mendoza', `${SITE}en/`],               impressions: 90 },
    ])
    const out = await fetchTopPages('tok', SITE, opts({ queries: ['Alquiler de autos Mendoza', 'rent a car mendoza'] }))
    expect(out.get('alquiler de autos mendoza')).toEqual({ topPage: SITE, pageCount: 2 })
    expect(out.get('rent a car mendoza')).toEqual({ topPage: `${SITE}en/`, pageCount: 1 })
  })

  it('filtra por las keywords trackeadas con regex exacta y escapada, y por país', async () => {
    querySearchConsole.mockResolvedValue([])
    await fetchTopPages('tok', SITE, opts({ queries: ['autos (mendoza)', 'a.b'] }))
    const { dimensions, dimensionFilterGroups } = querySearchConsole.mock.calls[0][2]
    expect(dimensions).toEqual(['query', 'page'])
    const [qf, cf] = dimensionFilterGroups[0].filters
    expect(qf).toEqual({ dimension: 'query', operator: 'includingRegex', expression: '(?i)^(autos \\(mendoza\\)|a\\.b)$' })
    expect(cf).toEqual({ dimension: 'country', operator: 'equals', expression: 'arg' })
  })

  it('pide de a tandas de 20 y, si una falla, sigue con las demás', async () => {
    const queries = Array.from({ length: 25 }, (_, i) => `kw ${i}`)
    querySearchConsole
      .mockRejectedValueOnce(new Error('quota'))
      .mockResolvedValueOnce([{ keys: ['kw 24', SITE], impressions: 10 }])
    const out = await fetchTopPages('tok', SITE, opts({ queries }))
    expect(querySearchConsole).toHaveBeenCalledTimes(2)
    expect(out.get('kw 24')).toEqual({ topPage: SITE, pageCount: 1 })
    expect(out.has('kw 0')).toBe(false)
  })
})
