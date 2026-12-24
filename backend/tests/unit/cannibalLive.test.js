const {
  annotateConflictsWithLive, reconcileRecommendation, splitByLive, urlsToCheck, verifyHreflangIssues,
  nextHreflangUrls, competingUrls,
} = require('../../src/lib/cannibalLive')

const BASE = 'https://mdzrentacar.com'

function conflict(urls, mainUrl) {
  return {
    query: 'alquiler de autos',
    language: 'default',
    urls: urls.map(u => ({ url: u, clicks: 0, impressions: 100 })),
    recommendation: { mainUrl: mainUrl ?? urls[0], steps: [] },
  }
}

function check(url, over = {}) {
  return { url, status: 200, redirectedTo: null, canonical: null, noindex: false, hreflang: [], error: null, ...over }
}

describe('annotateConflictsWithLive', () => {
  it('un 301 de hace meses deja el conflicto como ya resuelto en el sitio', () => {
    // El caso reportado: recomendaba URLs que redirigen desde hace 40 días.
    const c = conflict([`${BASE}/autos`, `${BASE}/flota`])
    const checks = new Map([
      [`${BASE}/autos`,  check(`${BASE}/autos`)],
      [`${BASE}/flota`,  check(`${BASE}/flota`, { status: 301, redirectedTo: `${BASE}/autos` })],
    ])
    const [out] = annotateConflictsWithLive([c], checks)
    expect(out.live.fixed).toBe(true)
    expect(out.live.reason).toMatch(/Search Console mira días anteriores/)
    expect(out.urls.find(u => u.url === `${BASE}/flota`).live.state).toBe('redirect_to_other')
  })

  it('con dos URLs vivas el conflicto sigue abierto', () => {
    const c = conflict([`${BASE}/autos`, `${BASE}/flota`])
    const checks = new Map([
      [`${BASE}/autos`, check(`${BASE}/autos`)],
      [`${BASE}/flota`, check(`${BASE}/flota`)],
    ])
    const [out] = annotateConflictsWithLive([c], checks)
    expect(out.live).toBeUndefined()
    expect(out.urls.every(u => u.live.fixed === false)).toBe(true)
  })

  it('si la URL principal sugerida es justo la que redirige, elige otra entre las vivas', () => {
    // Antes solo avisaba (`live.warning`) y dejaba la recomendación consolidando hacia
    // una URL que ya no tiene contenido propio.
    const c = conflict([`${BASE}/autos`, `${BASE}/flota`, `${BASE}/precios`], `${BASE}/autos`)
    const checks = new Map([
      [`${BASE}/autos`,   check(`${BASE}/autos`, { status: 301, redirectedTo: 'https://otro.com/' })],
      [`${BASE}/flota`,   check(`${BASE}/flota`)],
      [`${BASE}/precios`, check(`${BASE}/precios`)],
    ])
    const [out] = annotateConflictsWithLive([c], checks)
    expect(out.live).toBeUndefined()
    expect(out.recommendation.mainUrl).not.toBe(`${BASE}/autos`)
    expect(out.recommendation.mainUrlNote).toMatch(/ya no responde con contenido propio/)
  })

  it('expone el canonical que declara cada página', () => {
    const c = conflict([`${BASE}/autos`, `${BASE}/flota`])
    const checks = new Map([
      [`${BASE}/autos`, check(`${BASE}/autos`, { canonical: `${BASE}/autos` })],
      [`${BASE}/flota`, check(`${BASE}/flota`)],
    ])
    const [out] = annotateConflictsWithLive([c], checks)
    expect(out.urls[0].live.canonical).toBe(`${BASE}/autos`)
    expect(out.urls[1].live.canonical).toBeNull()
  })

  it('si no se chequeó ninguna URL, el conflicto queda intacto', () => {
    const c = conflict([`${BASE}/autos`, `${BASE}/flota`])
    const [out] = annotateConflictsWithLive([c], new Map())
    expect(out).toBe(c)
  })

  it('un chequeo con error no da nada por arreglado', () => {
    const c = conflict([`${BASE}/autos`, `${BASE}/flota`])
    const checks = new Map([
      [`${BASE}/autos`, check(`${BASE}/autos`)],
      [`${BASE}/flota`, check(`${BASE}/flota`, { error: 'timeout', status: null })],
    ])
    const [out] = annotateConflictsWithLive([c], checks)
    expect(out.live).toBeUndefined()
  })
})

// Casos reportados (reporte #23 del proyecto 2): con tres URLs, una ya redirigía a otra
// del conflicto y el paso seguía diciendo "como último recurso: aplicar 301 de <esa URL>".
describe('reconcileRecommendation — los pasos se arman con lo que se sabe en vivo', () => {
  const OLD  = `${BASE}/en/car-rental-at-the-airport/`
  const AIR  = `${BASE}/en/mendoza-airport-car-rental/`
  const HOME = `${BASE}/en/car-rental-mendoza/`

  function stored() {
    return {
      query: 'car rental mendoza airport',
      language: 'en',
      urls: [
        { url: HOME, clicks: 0, impressions: 480, position: 29.2, protected: false, countries: [{ code: 'ARG', impressions: 300, share: 0.62 }],
          live: { state: 'live', fixed: false, note: null, target: null, status: 200 } },
        { url: AIR,  clicks: 0, impressions: 370, position: 48.9, protected: false, countries: [],
          live: { state: 'live', fixed: false, note: null, target: null, status: 200 } },
        { url: OLD,  clicks: 0, impressions: 120, position: 55,   protected: false, countries: [],
          live: { state: 'redirect_to_other', fixed: true, note: `Redirige (HTTP 301) a ${AIR}`, target: AIR, status: 301 } },
      ],
      recommendation: {
        mainUrl: AIR, mainUrlReason: 'x',
        steps: ['a', 'b', 'c', `Como último recurso: aplicar 301 de ${HOME}, ${OLD} hacia la principal, o noindex si no se puede redirigir.`],
      },
    }
  }

  it('ningún paso propone 301 ni noindex sobre una URL que ya redirige', () => {
    const out = reconcileRecommendation(stored())
    const lastResort = out.recommendation.steps.find(s => s.startsWith('Como último recurso'))
    expect(lastResort).toBeDefined()
    expect(lastResort).not.toContain(OLD)
  })

  it('nombra la ya resuelta aparte, con el motivo y sin pedir nada', () => {
    const [first] = reconcileRecommendation(stored()).recommendation.steps
    expect(first).toMatch(/^Ya resuelto en el sitio, no hace falta tocarla/)
    expect(first).toContain(OLD)
    expect(first).toContain('Redirige (HTTP 301)')
  })

  it('la principal se elige solo entre las vivas', () => {
    const c = stored()
    c.urls[2].clicks = 9 // la redirigida tenía los clics: igual no puede ser la principal
    const out = reconcileRecommendation(c)
    expect([HOME, AIR]).toContain(out.recommendation.mainUrl)
  })

  it('no suma las impresiones de la redirigida a su destino', () => {
    const out = reconcileRecommendation(stored())
    expect(out.urls.find(u => u.url === AIR).impressions).toBe(370)
  })

  it('es idempotente: reaplicarla en lectura no cambia nada', () => {
    const c = stored()
    c.recommendation.mainUrl = OLD // fuerza la nota de "la anterior ya no responde"
    const once = reconcileRecommendation(c)
    expect(once.recommendation.mainUrlNote).toBeTruthy()
    expect(reconcileRecommendation(once)).toEqual(once)
  })

  it('limpia el aviso viejo de los reportes guardados con la versión anterior', () => {
    const c = { ...stored(), live: { fixed: false, warning: 'La URL principal sugerida (...) ya no responde' } }
    expect(reconcileRecommendation(c).live).toBeUndefined()
  })

  it('conserva los países para el aviso de segmentación geográfica', () => {
    const c = stored()
    c.urls[0].countries = [{ code: 'ARG', impressions: 400, share: 0.9 }]
    c.urls[1].countries = [{ code: 'USA', impressions: 300, share: 0.9 }]
    expect(reconcileRecommendation(c).recommendation.geoNote).toMatch(/países distintos/)
  })

  it('sin URLs resueltas no toca nada', () => {
    const c = stored()
    c.urls[2].live = { ...c.urls[2].live, fixed: false, state: 'live' }
    expect(reconcileRecommendation(c)).toBe(c)
  })

  // QA del reporte #34: los conflictos ya resueltos en el sitio seguían con los pasos de
  // groupConflicts ("mendoza en auto": 301 sobre la que ya redirige; "alquiler de autos
  // mendoza aeropuerto": la principal era la redirigida).
  describe('conflicto ya resuelto en el sitio (queda una sola viva)', () => {
    const OLD_ES = `${BASE}/alquiler-de-auto-en-aeropuerto/`
    const NEW_ES = `${BASE}/alquiler-auto-mendoza-aeropuerto/`
    const done = () => ({
      query: 'alquiler de autos mendoza aeropuerto', language: 'default',
      urls: [
        { url: OLD_ES, clicks: 3, impressions: 200, live: { state: 'redirect_to_other', fixed: true, note: `Redirige (HTTP 301) a ${NEW_ES}`, target: NEW_ES, status: 301 } },
        { url: NEW_ES, clicks: 0, impressions: 80,  live: { state: 'live', fixed: false, note: null, target: null, status: 200 } },
      ],
      live: { fixed: true, reason: 'Ya está resuelto en el sitio' },
      recommendation: {
        mainUrl: OLD_ES, mainUrlReason: 'más clics (3)', protectedUrls: [],
        steps: ['a', 'b', 'c', `Como último recurso: aplicar 301 de ${NEW_ES} hacia la principal, o noindex si no se puede redirigir.`],
      },
    })

    it('la principal es la que sigue viva', () => {
      const out = reconcileRecommendation(done())
      expect(out.recommendation.mainUrl).toBe(NEW_ES)
      expect(out.recommendation.mainUrlReason).toMatch(/única que sigue viva/)
    })

    it('ningún paso propone 301 ni noindex: solo esperar a Search Console', () => {
      const { steps } = reconcileRecommendation(done()).recommendation
      expect(steps.join(' ')).not.toMatch(/301 de|noindex si/)
      expect(steps[0]).toMatch(/^Ya resuelto en el sitio/)
      expect(steps[1]).toMatch(/No queda nada por hacer/)
    })

    it('sigue marcado como resuelto en el sitio, y es idempotente', () => {
      const once = reconcileRecommendation(done())
      expect(once.live.fixed).toBe(true)
      expect(reconcileRecommendation(once)).toEqual(once)
    })
  })
})

describe('competingUrls', () => {
  it('no cuenta las que ya redirigen (QA: "3 URLs compiten" incluía la redirigida)', () => {
    const c = { urls: [{ url: 'a', live: { fixed: true } }, { url: 'b' }, { url: 'c', live: { fixed: false } }] }
    expect(competingUrls(c).map(u => u.url)).toEqual(['b', 'c'])
  })
})

describe('splitByLive', () => {
  it('separa pendientes de ya resueltos sin perder ninguno', () => {
    const a = { query: 'a' }
    const b = { query: 'b', live: { fixed: true } }
    const { pending, fixedLive } = splitByLive([a, b])
    expect(pending).toEqual([a])
    expect(fixedLive).toEqual([b])
  })
})

describe('urlsToCheck', () => {
  it('no repite URLs y respeta el tope', () => {
    const conflicts = [conflict([`${BASE}/a`, `${BASE}/b`]), conflict([`${BASE}/b`, `${BASE}/c`])]
    expect(urlsToCheck(conflicts)).toEqual([`${BASE}/a`, `${BASE}/b`, `${BASE}/c`])
    expect(urlsToCheck(conflicts, 2)).toHaveLength(2)
  })
})

describe('verifyHreflangIssues', () => {
  const issue = {
    query: 'alquiler de autos',
    urls: [
      { url: `${BASE}/autos`,   language: 'default' },
      { url: `${BASE}/en/cars`, language: 'en' },
    ],
  }

  it('etiquetas bien puestas: el hallazgo desaparece y se cuenta como revisado', () => {
    const { hreflangIssues, hreflangOkCount } = verifyHreflangIssues([issue], new Map(), () => ({ ok: true, checked: true, problems: [] }))
    expect(hreflangIssues).toHaveLength(0)
    expect(hreflangOkCount).toBe(1)
  })

  it('etiquetas mal: el hallazgo queda, con el detalle de qué falta', () => {
    const problems = [{ type: 'no_self', url: `${BASE}/autos`, detail: 'No se autorreferencia' }]
    const { hreflangIssues } = verifyHreflangIssues([issue], new Map(), () => ({ ok: false, checked: true, problems }))
    expect(hreflangIssues).toHaveLength(1)
    expect(hreflangIssues[0].verified).toBe(true)
    expect(hreflangIssues[0].suggestion).toMatch(/No se autorreferencia/)
  })

  it('sin poder leer las páginas, queda como error de lectura y no como problema de hreflang', () => {
    const { hreflangIssues } = verifyHreflangIssues([issue], new Map(), () => ({ ok: false, checked: false, problems: [] }))
    expect(hreflangIssues[0].verified).toBe(false)
    expect(hreflangIssues[0].readError).toBe(true)
    expect(hreflangIssues[0].suggestion).toMatch(/^Error de lectura, no un problema de hreflang/)
  })
})

// Reporte #23 del proyecto 2: la versión en español con más impresiones era
// /alquiler-de-auto-en-aeropuerto/, que ya da 301. Se tomaba igual como "la versión del
// idioma", no se podía leer y el hallazgo salía "sin verificar".
describe('verifyHreflangIssues — cada idioma se representa con una URL viva', () => {
  const OLD_ES = `${BASE}/alquiler-de-auto-en-aeropuerto/`
  const ES     = `${BASE}/alquiler-auto-mendoza-aeropuerto/`
  const EN     = `${BASE}/en/mendoza-airport-car-rental/`
  const tags = [
    { lang: 'es', href: ES },
    { lang: 'en', href: EN },
  ]
  const issue = {
    query: 'mendoza airport car rental',
    urls: [
      { url: OLD_ES, language: 'default', impressions: 200, candidates: [OLD_ES, ES] },
      { url: EN,     language: 'en',      impressions: 120, candidates: [EN] },
    ],
  }

  it('saltea la que redirige y compara la siguiente del idioma', () => {
    const checks = new Map([
      [OLD_ES, check(OLD_ES, { status: 301, redirectedTo: ES })],
      [ES,     check(ES, { hreflang: tags })],
      [EN,     check(EN, { hreflang: tags })],
    ])
    const { hreflangIssues, hreflangOkCount } = verifyHreflangIssues([issue], checks)
    expect(hreflangIssues).toHaveLength(0) // recíprocas y válidas: no es hallazgo
    expect(hreflangOkCount).toBe(1)
  })

  it('si queda un problema real, muestra la URL que se comparó y anota la excluida', () => {
    const checks = new Map([
      [OLD_ES, check(OLD_ES, { status: 301, redirectedTo: ES })],
      [ES,     check(ES, { hreflang: [{ lang: 'es', href: ES }] })], // no declara la en
      [EN,     check(EN, { hreflang: tags })],
    ])
    const [out] = verifyHreflangIssues([issue], checks).hreflangIssues
    expect(out.verified).toBe(true)
    expect(out.urls.map(u => u.url)).toEqual([ES, EN])
    expect(out.excluded).toEqual([expect.objectContaining({ url: OLD_ES, reason: expect.stringMatching(/Redirige/) })])
  })

  it('si a un idioma no le queda ninguna URL viva, no hay nada que emparejar', () => {
    const onlyOld = { ...issue, urls: [{ ...issue.urls[0], candidates: [OLD_ES] }, issue.urls[1]] }
    const checks = new Map([
      [OLD_ES, check(OLD_ES, { status: 301, redirectedTo: ES })],
      [EN,     check(EN, { hreflang: tags })],
    ])
    const out = verifyHreflangIssues([onlyOld], checks)
    expect(out.hreflangIssues).toHaveLength(0)
    expect(out.hreflangGoneCount).toBe(1)
  })

  it('una falla pasajera no se saltea: no se sabe, así que queda como error de lectura', () => {
    const checks = new Map([
      [OLD_ES, check(OLD_ES, { status: null, error: 'timeout' })],
      [ES,     check(ES, { hreflang: tags })],
      [EN,     check(EN, { hreflang: tags })],
    ])
    const [out] = verifyHreflangIssues([issue], checks).hreflangIssues
    expect(out.readError).toBe(true)
  })

  it('pide la siguiente candidata solo cuando la anterior ya no está', () => {
    expect(nextHreflangUrls([issue], new Map())).toEqual([OLD_ES, EN])
    const afterFirst = new Map([
      [OLD_ES, check(OLD_ES, { status: 301, redirectedTo: ES })],
      [EN,     check(EN)],
    ])
    expect(nextHreflangUrls([issue], afterFirst)).toEqual([ES])
    const allLive = new Map([[OLD_ES, check(OLD_ES)], [EN, check(EN)]])
    expect(nextHreflangUrls([issue], allLive)).toEqual([])
  })
})
