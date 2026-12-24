const {
  detectLanguage, classifyJunkUrl, pickMainUrl, normalizeUrlForCompare,
  calcSeverity, groupConflicts, slugMatchScore, topCountries, geoSplitNote,
  competingThreshold, splitCompeting,
} = require('../../src/lib/cannibalAnalysis')

describe('detectLanguage', () => {
  it('detecta idioma por prefijo de ruta reconocido', () => {
    expect(detectLanguage('https://mdzrentacar.com/en/cars')).toBe('en')
    expect(detectLanguage('https://mdzrentacar.com/pt/carros')).toBe('pt')
    expect(detectLanguage('https://mdzrentacar.com/en-us/cars')).toBe('en')
  })

  it('sin prefijo reconocido devuelve default', () => {
    expect(detectLanguage('https://mdzrentacar.com/autos')).toBe('default')
    expect(detectLanguage('https://mdzrentacar.com/')).toBe('default')
  })

  it('no confunde un segmento no-idioma con un prefijo', () => {
    expect(detectLanguage('https://mdzrentacar.com/xx/cars')).toBe('default')
  })

  it('URL inválida devuelve default sin lanzar', () => {
    expect(detectLanguage('no-es-una-url')).toBe('default')
  })
})

describe('classifyJunkUrl', () => {
  it('detecta URLs con parámetros de query', () => {
    const r = classifyJunkUrl('https://mdzrentacar.com/?page_id=0')
    expect(r).not.toBeNull()
    expect(r.reason).toMatch(/parámetros/i)
  })

  it('detecta slugs numéricos', () => {
    const r = classifyJunkUrl('https://mdzrentacar.com/en/19947-2/')
    expect(r).not.toBeNull()
    expect(r.reason).toMatch(/numérico/i)
  })

  it('detecta feeds y paginación', () => {
    expect(classifyJunkUrl('https://mdzrentacar.com/feed/')).not.toBeNull()
    expect(classifyJunkUrl('https://mdzrentacar.com/blog/page/3/')).not.toBeNull()
  })

  it('no marca URLs de contenido normales', () => {
    expect(classifyJunkUrl('https://mdzrentacar.com/autos')).toBeNull()
    expect(classifyJunkUrl('https://mdzrentacar.com/en/cars')).toBeNull()
  })

  it('URL inválida devuelve null sin lanzar', () => {
    expect(classifyJunkUrl('no-es-una-url')).toBeNull()
  })
})

describe('calcSeverity', () => {
  it('mantiene el comportamiento original (score aditivo 0-100)', () => {
    const urls = [{ position: 5, ctr: 0.01 }, { position: 8, ctr: 0.03 }]
    const { label, score } = calcSeverity(urls, 1000)
    expect(score).toBeGreaterThan(0)
    expect(['Alta', 'Media', 'Baja']).toContain(label)
  })
})

describe('normalizeUrlForCompare', () => {
  it('ignora mayúsculas de host y slash final', () => {
    expect(normalizeUrlForCompare('https://MDZrentacar.com/autos/'))
      .toBe(normalizeUrlForCompare('https://mdzrentacar.com/autos'))
  })

  it('distingue paths distintos', () => {
    expect(normalizeUrlForCompare('https://mdzrentacar.com/autos'))
      .not.toBe(normalizeUrlForCompare('https://mdzrentacar.com/flota'))
  })
})

describe('pickMainUrl', () => {
  it('elige la de más clics', () => {
    const urls = [
      { url: 'a', clicks: 5, impressions: 100, position: 3 },
      { url: 'b', clicks: 20, impressions: 80, position: 5 },
    ]
    const { url, reason } = pickMainUrl(urls)
    expect(url).toBe('b')
    expect(reason).toMatch(/clics/)
  })

  it('empate en clics decide por impresiones', () => {
    const urls = [
      { url: 'a', clicks: 0, impressions: 50, position: 3 },
      { url: 'b', clicks: 0, impressions: 200, position: 5 },
    ]
    const { url, reason } = pickMainUrl(urls)
    expect(url).toBe('b')
    expect(reason).toMatch(/impresiones/)
  })
})

// ─── groupConflicts: escenario sintético tipo MDZ Rent a Car (ES default + /en/ + /pt/, Polylang) ───

function row(query, page, { country = 'arg', clicks = 0, impressions = 0, ctr = 0, position = 10 } = {}) {
  return { query, page, country, clicks, impressions, ctr, position }
}

describe('groupConflicts — escenario MDZ (ES default + /en/ + /pt/)', () => {
  const BASE = 'https://mdzrentacar.com'

  it('agrupa canibalización real solo entre URLs del mismo idioma', () => {
    const rows = [
      row('alquiler de autos mendoza', `${BASE}/autos`,  { clicks: 30, impressions: 400, ctr: 0.075, position: 3 }),
      row('alquiler de autos mendoza', `${BASE}/flota`,  { clicks: 10, impressions: 300, ctr: 0.033, position: 6 }),
    ]
    const { conflicts, hreflangIssues } = groupConflicts(rows)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].query).toBe('alquiler de autos mendoza')
    expect(conflicts[0].language).toBe('default')
    expect(hreflangIssues).toHaveLength(0)
  })

  it('separa URLs de distinto idioma como hallazgo de hreflang, no canibalización', () => {
    const rows = [
      row('car rental mendoza', `${BASE}/autos`,    { clicks: 15, impressions: 300, position: 4 }), // default/ES
      row('car rental mendoza', `${BASE}/en/cars`,  { clicks: 25, impressions: 350, position: 2 }), // en
    ]
    const { conflicts, hreflangIssues } = groupConflicts(rows)
    expect(conflicts).toHaveLength(0)
    expect(hreflangIssues).toHaveLength(1)
    expect(hreflangIssues[0].urls.map(u => u.language).sort()).toEqual(['default', 'en'])
  })

  it('cada idioma del hallazgo guarda sus candidatas por impresiones, para reemplazar una que ya redirige', () => {
    const rows = [
      row('mendoza airport car rental', `${BASE}/aeropuerto-viejo`, { impressions: 200 }),
      row('mendoza airport car rental', `${BASE}/aeropuerto`,       { impressions: 150 }),
      row('mendoza airport car rental', `${BASE}/en/airport`,       { impressions: 300 }),
    ]
    const [issue] = groupConflicts(rows).hreflangIssues
    const es = issue.urls.find(u => u.language === 'default')
    expect(es.url).toBe(`${BASE}/aeropuerto-viejo`)
    expect(es.candidates).toEqual([`${BASE}/aeropuerto-viejo`, `${BASE}/aeropuerto`])
  })

  it('detecta cannibalización same-language anidada dentro de un hallazgo de hreflang', () => {
    const rows = [
      row('aluguel de carros mendoza', `${BASE}/autos`,         { clicks: 5,  impressions: 200, position: 8 }), // default
      row('aluguel de carros mendoza', `${BASE}/pt/carros`,     { clicks: 20, impressions: 300, position: 2 }), // pt
      row('aluguel de carros mendoza', `${BASE}/pt/carros-2`,   { clicks: 8,  impressions: 150, position: 5 }), // pt también
    ]
    const { conflicts, hreflangIssues } = groupConflicts(rows)
    expect(hreflangIssues).toHaveLength(1) // default vs pt
    expect(conflicts).toHaveLength(1) // las 2 URLs /pt/ compiten entre sí
    expect(conflicts[0].language).toBe('pt')
    expect(conflicts[0].urls).toHaveLength(2)
  })

  it('excluye ?page_id=0 y slugs numéricos como URLs indexadas por error, fuera de severidad/impresiones en riesgo', () => {
    const rows = [
      row('mdz rent a car', `${BASE}/?page_id=0`,       { clicks: 2, impressions: 500, position: 15 }),
      row('mdz rent a car', `${BASE}/en/19947-2/`,      { clicks: 1, impressions: 450, position: 20 }),
      row('mdz rent a car', `${BASE}/autos`,            { clicks: 40, impressions: 600, position: 2 }),
    ]
    const { conflicts, indexedByMistake, trafficAtRisk } = groupConflicts(rows)
    const junkUrls = indexedByMistake.map(j => j.url)
    expect(junkUrls).toContain(`${BASE}/?page_id=0`)
    expect(junkUrls).toContain(`${BASE}/en/19947-2/`)
    // Con las junk URLs afuera, "mdz rent a car" queda con una sola URL real → no es conflicto.
    expect(conflicts.find(c => c.query === 'mdz rent a car')).toBeUndefined()
    expect(trafficAtRisk).not.toBeGreaterThanOrEqual(500) // las impresiones de las junk no cuentan
  })

  it('descarta queries con menos de 50 impresiones totales', () => {
    const rows = [
      row('query rara', `${BASE}/a`, { clicks: 1, impressions: 10, position: 10 }),
      row('query rara', `${BASE}/b`, { clicks: 1, impressions: 10, position: 12 }),
    ]
    const { conflicts, hreflangIssues } = groupConflicts(rows)
    expect(conflicts).toHaveLength(0)
    expect(hreflangIssues).toHaveLength(0)
  })

  it('URL protegida entre las secundarias: no se recomienda 301/noindex para ella', () => {
    const rows = [
      row('alquiler de autos mendoza', `${BASE}/autos`,  { clicks: 30, impressions: 400, position: 3 }),
      row('alquiler de autos mendoza', `${BASE}/flota`,  { clicks: 10, impressions: 300, position: 6 }),
    ]
    const { conflicts } = groupConflicts(rows, { protectedUrls: [`${BASE}/flota`] })
    expect(conflicts).toHaveLength(1)
    const { recommendation } = conflicts[0]
    expect(recommendation.mainUrl).toBe(`${BASE}/autos`)
    expect(recommendation.protectedUrls).toContain(`${BASE}/flota`)
    expect(recommendation.steps.some(s => /301.*flota/.test(s))).toBe(false)
    expect(recommendation.steps.some(s => /protegida/i.test(s))).toBe(true)
  })

  it('con languageFilter activo, restringe conflictos a ese idioma y no genera hreflang', () => {
    const rows = [
      row('car rental mendoza', `${BASE}/autos`,       { clicks: 15, impressions: 300, position: 4 }), // default
      row('car rental mendoza', `${BASE}/en/cars`,     { clicks: 25, impressions: 350, position: 2 }), // en
      row('car rental mendoza', `${BASE}/en/cars-2`,   { clicks: 10, impressions: 200, position: 5 }), // en también
    ]
    const { conflicts, hreflangIssues } = groupConflicts(rows, { languageFilter: 'en' })
    expect(hreflangIssues).toHaveLength(0)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].language).toBe('en')
    expect(conflicts[0].urls).toHaveLength(2)
  })

  it('respeta languageOverrides (ej. idioma detectado por fetch de html lang) en vez de default', () => {
    const rows = [
      row('aluguel carros', `${BASE}/sem-prefixo`,  { clicks: 20, impressions: 300, position: 2 }),
      row('aluguel carros', `${BASE}/pt/carros`,    { clicks: 10, impressions: 250, position: 4 }),
    ]
    const languageOverrides = new Map([[`${BASE}/sem-prefixo`, 'pt']])
    const { conflicts, hreflangIssues } = groupConflicts(rows, { languageOverrides })
    // Ambas quedan como 'pt' gracias al override → conflicto real, no hreflang.
    expect(hreflangIssues).toHaveLength(0)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].language).toBe('pt')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
//  Intención (ruta vs búsqueda) y país de la búsqueda
// ─────────────────────────────────────────────────────────────────────────────

const SITE = 'https://mdzrentacar.com'

describe('slugMatchScore — la marca en el slug no cuenta', () => {
  it('borra el nombre de marca de la ruta antes de medir intención', () => {
    // Con "mdz" como query, esta ruta puntuaba 1 solo porque la marca está en el slug
    // — y con eso le ganaba a la home. La marca está en rutas de todo el sitio: no dice
    // nada sobre qué página responde la búsqueda (misma razón por la que no se mira el dominio).
    const url = `${SITE}/politica-de-cancelacion-mdz-rent-a-car/`
    expect(slugMatchScore(url, 'mdz')).toBe(1)
    expect(slugMatchScore(url, 'mdz', ['mdz rent a car'])).toBe(0)
  })

  it('matchea el término de marca con cualquier separador', () => {
    expect(slugMatchScore(`${SITE}/mdz_rent_a_car/precios`, 'mdz', ['mdz rent a car'])).toBe(0)
    expect(slugMatchScore(`${SITE}/mdzrentacar/precios`, 'mdz', ['mdzrentacar'])).toBe(0)
  })

  it('el término confirmado junto matchea el slug separado, y al revés', () => {
    // Por tokens, "mdzrentacar" no matcheaba "mdz-rent-a-car" y el slug seguía
    // puntuando "rent" y "car" para una búsqueda que es solo la marca.
    const url = `${SITE}/politica-de-cancelacion-mdz-rent-a-car/`
    expect(slugMatchScore(url, 'mdz rent a car', ['mdzrentacar'])).toBe(0)
    expect(slugMatchScore(`${SITE}/mdzrentacar/precios`, 'rent car', ['mdz rent a car'])).toBe(0)
  })

  it('no toca las palabras que SÍ son intención', () => {
    const url = `${SITE}/mdz-rent-a-car-aeropuerto-mendoza/`
    expect(slugMatchScore(url, 'aeropuerto mendoza', ['mdz rent a car'])).toBe(2)
  })
})

describe('slugMatchScore', () => {
  it('cuenta las palabras de la búsqueda que están en la ruta', () => {
    expect(slugMatchScore(`${SITE}/en/car-rental-mendoza-airport/`, 'car hire mendoza airport')).toBe(3)
    expect(slugMatchScore(`${SITE}/en/`, 'car hire mendoza airport')).toBe(0)
  })

  it('ignora preposiciones, artículos y el prefijo de idioma', () => {
    // "en" es stopword Y el prefijo de idioma: no puede valer como coincidencia.
    expect(slugMatchScore(`${SITE}/en/`, 'car rental in mendoza')).toBe(0)
    expect(slugMatchScore(`${SITE}/alquiler-de-autos`, 'alquiler de autos')).toBe(2)
  })

  it('tolera tildes en la búsqueda', () => {
    expect(slugMatchScore(`${SITE}/alquiler-de-autos-aeropuerto`, 'alquiler autos aeropuerto')).toBe(3)
    expect(slugMatchScore(`${SITE}/camion-y-remolque`, 'camión remolque')).toBe(2)
  })

  it('no cuenta el dominio — la marca está en todas las URLs', () => {
    expect(slugMatchScore('https://autosmendoza.com/contacto', 'autos mendoza')).toBe(0)
  })

  it('URL inválida no lanza', () => {
    expect(slugMatchScore('no-es-url', 'autos')).toBe(0)
  })
})

describe('pickMainUrl — intención cuando nadie tiene clics', () => {
  const home    = { url: `${SITE}/en/`, clicks: 0, impressions: 900, position: 18 }
  const landing = { url: `${SITE}/en/car-rental-mendoza-airport/`, clicks: 0, impressions: 120, position: 12 }

  it('elige la landing específica sobre la home con más impresiones', () => {
    // El caso reportado: una home junta impresiones de TODAS las búsquedas, así que
    // ordenando por impresiones ganaba siempre contra la landing que responde la query.
    const r = pickMainUrl([home, landing], 'car hire mendoza airport')
    expect(r.url).toBe(landing.url)
    expect(r.reason).toMatch(/responde a la búsqueda/)
  })

  it('los clics siguen mandando sobre la intención', () => {
    const homeConClicks = { ...home, clicks: 30 }
    const r = pickMainUrl([homeConClicks, landing], 'car hire mendoza airport')
    expect(r.url).toBe(homeConClicks.url)
    expect(r.reason).toMatch(/más clics/)
  })

  it('sin señal de intención en ninguna ruta, vuelve al criterio de siempre', () => {
    const a = { url: `${SITE}/flota`, clicks: 0, impressions: 500, position: 10 }
    const b = { url: `${SITE}/precios`, clicks: 0, impressions: 100, position: 8 }
    const r = pickMainUrl([a, b], 'car hire mendoza airport')
    expect(r.url).toBe(a.url)
    expect(r.reason).toMatch(/más impresiones/)
  })

  it('con una sola URL no inventa un desempate', () => {
    expect(pickMainUrl([landing], 'car hire mendoza airport').reason).toMatch(/más clics/)
  })
})

describe('topCountries', () => {
  it('ordena por impresiones, recorta a 3 y calcula la porción', () => {
    const r = topCountries({ arg: 600, usa: 300, bra: 80, chl: 20 })
    expect(r.map(c => c.code)).toEqual(['ARG', 'USA', 'BRA'])
    expect(r[0].share).toBe(0.6)
  })

  it('sin datos de país devuelve lista vacía', () => {
    expect(topCountries({})).toEqual([])
    expect(topCountries(undefined)).toEqual([])
    expect(topCountries({ arg: 0 })).toEqual([])
  })
})

describe('geoSplitNote', () => {
  const main  = { url: `${SITE}/alquiler-autos`, countries: { arg: 900, usa: 100 } }
  const other = { url: `${SITE}/en/car-rental`, countries: { usa: 800, arg: 50 } }

  it('avisa cuando cada URL gana en un país distinto', () => {
    const note = geoSplitNote(main.url, [main, other])
    expect(note).toMatch(/ARG/)
    expect(note).toMatch(/USA/)
    expect(note).toMatch(/segmentación geográfica/)
  })

  it('no avisa si las dos vienen del mismo país', () => {
    expect(geoSplitNote(main.url, [main, { ...other, countries: { arg: 700, usa: 50 } }])).toBeNull()
  })

  it('no avisa si el país no está concentrado — una diferencia de cola larga no es señal', () => {
    const difusa = { url: `${SITE}/en/car-rental`, countries: { usa: 300, arg: 280, bra: 200 } }
    expect(geoSplitNote(main.url, [main, difusa])).toBeNull()
  })

  it('sin datos de país no avisa', () => {
    expect(geoSplitNote(main.url, [{ url: main.url }, { url: other.url }])).toBeNull()
  })
})

describe('groupConflicts — país en el resultado', () => {
  it('conserva el país de la búsqueda por URL y para el conflicto', () => {
    const rows = [
      { query: 'alquiler de autos', page: `${SITE}/alquiler-autos`, country: 'arg', clicks: 0, impressions: 400, ctr: 0, position: 8 },
      { query: 'alquiler de autos', page: `${SITE}/alquiler-autos`, country: 'usa', clicks: 0, impressions: 50, ctr: 0, position: 14 },
      { query: 'alquiler de autos', page: `${SITE}/blog/alquiler-autos`, country: 'arg', clicks: 0, impressions: 200, ctr: 0, position: 15 },
    ]
    const { conflicts } = groupConflicts(rows)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].countries.map(c => c.code)).toEqual(['ARG', 'USA'])
    expect(conflicts[0].urls[0].countries[0]).toEqual({ code: 'ARG', impressions: 400, share: 0.89 })
  })
})


// ──────────────────────────────────────────────────────────────────────
//  Piso por URL: qué significa "competir" por una keyword
// ──────────────────────────────────────────────────────────────────────

describe('competingThreshold / splitCompeting', () => {
  it('10% de las impresiones de la keyword, con piso absoluto de 5', () => {
    expect(competingThreshold(300)).toBe(30)
    expect(competingThreshold(20)).toBe(5)   // el 10% sería 2: manda el piso
    expect(competingThreshold(0)).toBe(5)
  })

  it('deja afuera la URL con impresiones residuales', () => {
    const home   = { url: 'https://x.com/',        impressions: 293 }
    const policy = { url: 'https://x.com/pol/',    impressions: 7 }
    const { competing, residual } = splitCompeting([home, policy])
    expect(competing.map(u => u.url)).toEqual([home.url])
    expect(residual.map(u => u.url)).toEqual([policy.url])
  })
})

describe('groupConflicts — piso por URL (casos reportados en MDZ)', () => {
  const BASE = 'https://mdzrentacar.com'

  it('"mdz": la página con 7 impresiones no entra al conflicto contra la home con 293', () => {
    // El bug reportado tenía DOS capas: sin piso por URL, la política de cancelación
    // entraba al conflicto con 7 de 300 impresiones y, ya adentro, ganaba el desempate
    // de intención de pickMainUrl porque su slug contiene "mdz". Con el piso ni siquiera
    // llega a ser una competidora, así que no hay conflicto que resolver.
    const rows = [
      row('mdz', `${BASE}/`,                                   { clicks: 0, impressions: 293, position: 12 }),
      row('mdz', `${BASE}/politica-de-cancelacion-mdz-rent-a-car/`, { clicks: 0, impressions: 7, position: 40 }),
    ]
    const { conflicts } = groupConflicts(rows)
    expect(conflicts).toHaveLength(0)
  })

  it('una URL con más del 90% de las impresiones no genera conflicto (sale del mismo piso)', () => {
    const rows = [
      row('alquiler autos mendoza', `${BASE}/autos`, { clicks: 5, impressions: 950, position: 3 }),
      row('alquiler autos mendoza', `${BASE}/notas`, { clicks: 0, impressions: 40,  position: 35 }),
    ]
    const { conflicts } = groupConflicts(rows)
    expect(conflicts).toHaveLength(0)
  })

  it('la landing específica con una parte real de las impresiones SÍ sigue compitiendo', () => {
    // El caso que motivó el desempate por intención: 120 de 1020 = 11.8%, arriba del piso.
    const rows = [
      row('car hire mendoza airport', `${BASE}/en/`,                          { clicks: 0, impressions: 900, position: 18 }),
      row('car hire mendoza airport', `${BASE}/en/car-rental-mendoza-airport/`, { clicks: 0, impressions: 120, position: 12 }),
    ]
    const { conflicts } = groupConflicts(rows)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].recommendation.mainUrl).toBe(`${BASE}/en/car-rental-mendoza-airport/`)
  })

  it('las impresiones residuales no inflan el conflicto cuando SÍ hay dos competidoras', () => {
    const rows = [
      row('alquiler de autos mendoza', `${BASE}/autos`,  { clicks: 30, impressions: 400, position: 3 }),
      row('alquiler de autos mendoza', `${BASE}/flota`,  { clicks: 10, impressions: 300, position: 6 }),
      row('alquiler de autos mendoza', `${BASE}/contacto`, { clicks: 0, impressions: 4, position: 60 }),
    ]
    const { conflicts } = groupConflicts(rows)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].urls.map(u => u.url)).toEqual([`${BASE}/autos`, `${BASE}/flota`])
    expect(conflicts[0].totalImpressions).toBe(700) // sin las 4 de /contacto
  })

  it('hreflang: 2 impresiones en inglés contra 293 en español no son un hallazgo', () => {
    // Los 26 hallazgos falsos reportados: búsquedas en otro idioma con 1 a 4 impresiones.
    const rows = [
      row('alquiler de autos', `${BASE}/autos`,   { clicks: 10, impressions: 293, position: 4 }),
      row('alquiler de autos', `${BASE}/en/cars`, { clicks: 0,  impressions: 2,   position: 70 }),
    ]
    const { hreflangIssues, conflicts } = groupConflicts(rows)
    expect(hreflangIssues).toHaveLength(0)
    expect(conflicts).toHaveLength(0)
  })

  it('hreflang: el hallazgo lista UNA URL por idioma, no las hermanas del mismo idioma', () => {
    // El falso positivo reportado nacía acá: el hallazgo mandaba las dos URLs /en/ juntas
    // y la verificación les exigía declararse hreflang entre sí, cuando no son
    // traducciones una de otra. Que esas dos compitan es canibalización del idioma 'en'.
    const rows = [
      row('car rental mendoza', `${BASE}/autos`,                      { clicks: 10, impressions: 300, position: 4 }),
      row('car rental mendoza', `${BASE}/en/car-rental-mendoza`,       { clicks: 20, impressions: 250, position: 2 }),
      row('car rental mendoza', `${BASE}/en/mendoza-airport-rental`,   { clicks: 2,  impressions: 150, position: 9 }),
    ]
    const { hreflangIssues, conflicts } = groupConflicts(rows)
    expect(hreflangIssues).toHaveLength(1)
    expect(hreflangIssues[0].urls).toHaveLength(2) // una por idioma, no 3
    expect(hreflangIssues[0].urls.map(u => u.language).sort()).toEqual(['default', 'en'])
    // La representante de 'en' es la de más impresiones, y se informa cuántas hay
    const en = hreflangIssues[0].urls.find(u => u.language === 'en')
    expect(en.url).toBe(`${BASE}/en/car-rental-mendoza`)
    expect(en.urlsInLanguage).toBe(2)
    // Y las dos /en/ siguen siendo un conflicto de canibalización aparte
    expect(conflicts.filter(c => c.language === 'en')).toHaveLength(1)
  })

  it('hreflang: dos idiomas con parte real de la keyword siguen siendo un hallazgo, con su share', () => {
    const rows = [
      row('car rental mendoza', `${BASE}/autos`,   { clicks: 15, impressions: 300, position: 4 }),
      row('car rental mendoza', `${BASE}/en/cars`, { clicks: 25, impressions: 350, position: 2 }),
    ]
    const { hreflangIssues } = groupConflicts(rows)
    expect(hreflangIssues).toHaveLength(1)
    expect(hreflangIssues[0].urls.map(u => u.language).sort()).toEqual(['default', 'en'])
    expect(hreflangIssues[0].urls.every(u => u.share > 0.1)).toBe(true)
  })
})
