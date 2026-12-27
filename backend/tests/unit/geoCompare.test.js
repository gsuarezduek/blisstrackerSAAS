// La comparación GEO con un competidor (lib/geoCompare.js) y las señales que la
// alimentan (computeGeoSignals). Ver "GEO de un competidor" en
// docs/claude/marketing-geo-seo.md.

const { compareSignals, compareScores, countAdvantage, SIGNALS } = require('../../src/lib/geoCompare')
const { normalizeSiteUrl, sameSite } = require('../../src/lib/geoCompetitorUrl')
const { computeGeoSignals } = require('../../src/services/geoAudit.service')

const signals = over => ({
  wordCount: 500, isNoindex: false, likelySPA: false, hasFaq: false, hasAuthor: false, hasDates: false,
  statsMatches: 0, externalLinks: 0, hasRss: false, hasOgImage: false, hasOrgSchema: false, hasNapInSchema: false,
  schemaTypes: [], blockedCitationBots: [], llmsTxt: false, sitemap: false, ...over,
})
const byKey = rows => Object.fromEntries(rows.map(r => [r.key, r]))

describe('compareSignals', () => {
  test('lo que tiene el competidor y no el proyecto trae el título de la tarea', () => {
    const { rows } = compareSignals(signals(), signals({ hasFaq: true }))
    const faq = byKey(rows).hasFaq
    expect(faq).toMatchObject({ own: false, competitor: true, advantage: 'competitor' })
    expect(faq.task).toBeTruthy()
  })

  test('lo que tiene el proyecto y no el competidor es ventaja propia, sin tarea', () => {
    const faq = byKey(compareSignals(signals({ hasFaq: true }), signals()).rows).hasFaq
    expect(faq.advantage).toBe('own')
    expect(faq.task).toBeUndefined()
  })

  // noindex y SPA son malas: la fila se muestra en positivo ("indexable") para que en las
  // dos columnas ✓ siempre sea lo bueno.
  test('las señales negativas se invierten', () => {
    const r = byKey(compareSignals(signals({ isNoindex: true }), signals()).rows).isNoindex
    expect(r).toMatchObject({ own: false, competitor: true, advantage: 'competitor' })
  })

  test('bots de citación: bloquear alguno es ir atrás, y se ve cuáles', () => {
    const r = byKey(compareSignals(signals({ blockedCitationBots: ['ClaudeBot'] }), signals()).rows).blockedCitationBots
    expect(r).toMatchObject({ own: false, competitor: true, advantage: 'competitor', ownDetail: ['ClaudeBot'] })
  })

  test('el resumen no cuenta las mejoras menores (llms.txt)', () => {
    const { summary } = compareSignals(signals(), signals({ llmsTxt: true, hasFaq: true }))
    expect(summary).toEqual({ competitorAhead: 1, ownAhead: 0 })
  })

  test('tipos de schema: en los dos, solo propios, solo del competidor', () => {
    const { schemaTypes } = compareSignals(
      signals({ schemaTypes: ['Organization', 'WebSite'] }),
      signals({ schemaTypes: ['FAQPage', 'Organization'] }),
    )
    expect(schemaTypes).toEqual({ both: ['Organization'], onlyOwn: ['WebSite'], onlyCompetitor: ['FAQPage'] })
  })

  test('sin el sitio propio no hay filas que comparar', () => {
    expect(compareSignals(null, signals()).rows).toEqual([])
    expect(compareSignals(signals(), null).rows).toEqual([])
  })

  test('cada señal que define el catálogo existe en computeGeoSignals', () => {
    const keys = Object.keys(computeGeoSignals(SITE))
    for (const def of SIGNALS) expect(keys).toContain(def.key)
  })
})

describe('countAdvantage — solo cuenta una diferencia que se note', () => {
  test.each([
    [10, 11, 3, null],          // casi lo mismo
    [2, 6, 3, 'competitor'],
    [6, 2, 3, 'own'],
    [20, 24, 3, null],          // diferencia ≥ min pero no 50% más
    [400, 1000, 300, 'competitor'],
  ])('%i vs %i (min %i) → %s', (own, comp, min, expected) => {
    expect(countAdvantage(own, comp, min)).toBe(expected)
  })
})

describe('compareScores', () => {
  test('delta = competidor − propio, null si falta un lado', () => {
    const out = compareScores({ score: 60, eeat: 50 }, { score: 72, eeat: 55 })
    expect(out.score).toEqual({ own: 60, competitor: 72, delta: 12 })
    expect(out.components.find(c => c.key === 'eeat')).toEqual({ key: 'eeat', own: 50, competitor: 55, delta: 5 })
    expect(compareScores(null, { score: 72 }).score).toEqual({ own: null, competitor: 72, delta: null })
  })
})

describe('URLs', () => {
  test('normalizeSiteUrl agrega https y rechaza lo que no es un sitio', () => {
    expect(normalizeSiteUrl('rival.com')).toBe('https://rival.com/')
    expect(normalizeSiteUrl(' http://rival.com/x ')).toBe('http://rival.com/x')
    expect(normalizeSiteUrl('')).toBeNull()
    expect(normalizeSiteUrl('no es una url')).toBeNull()
    expect(normalizeSiteUrl('localhost')).toBeNull()
    expect(normalizeSiteUrl(null)).toBeNull()
  })

  test('sameSite ignora el www y el path', () => {
    expect(sameSite('https://www.mio.com/', 'https://mio.com/contacto')).toBe(true)
    expect(sameSite('https://mio.com/', 'https://rival.com/')).toBe(false)
  })
})

// Un sitio armado a mano con la forma que devuelve collectSiteData.
const SITE = {
  pageData: {
    wordCount: 800, isNoindex: false, likelySPA: false, hasFaq: false, hasAuthor: false, hasDates: true,
    statsMatches: 4, externalLinks: ['https://a.org', 'https://b.org'], rssLink: '', og: { image: 'x.jpg' },
    orgFields: null, schemaTypes: ['WebSite'],
  },
  extraPages: [
    { url: 'https://mio.com/contacto', hasFaq: true, hasAuthor: false, hasDates: false, orgFields: { name: true }, schemaTypes: ['LocalBusiness'] },
    { url: 'https://mio.com/caida', error: true, status: 500, hasAuthor: true },
  ],
  napRows: [{ url: 'https://mio.com/contacto', name: 'Mío', telephone: null, address: null }],
  robotsData: { hasRobotsTxt: true, citation: [{ name: 'ClaudeBot', blocked: true }, { name: 'PerplexityBot', blocked: false }] },
  llmsData: { exists: false },
  aiDiscovery: { sitemap: { exists: true } },
}

describe('computeGeoSignals', () => {
  test('junta el home con las páginas que se pudieron leer (no las caídas)', () => {
    expect(computeGeoSignals(SITE)).toEqual({
      pagesCrawled: 2, wordCount: 800, isNoindex: false, likelySPA: false,
      hasFaq: true,          // está en Contacto
      hasAuthor: false,      // la página caída no cuenta
      hasVisibleAuthor: false, hasVisibleDate: false, authorityLinks: 0, socialLinks: 0, hreflang: [], faqSchema: null,
      hasResponsiblePerson: false, staticReviews: 0,
      hasDates: true, statsMatches: 4, externalLinks: 2, hasRss: false, hasOgImage: true,
      hasOrgSchema: true, hasNapInSchema: true, schemaTypes: ['LocalBusiness', 'WebSite'],
      hasRobotsTxt: true, blockedCitationBots: ['ClaudeBot'], llmsTxt: false, sitemap: true,
    })
  })
})
