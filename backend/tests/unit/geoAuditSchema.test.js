const { flattenJsonLd, extractPageData, buildPrompt } = require('../../src/services/geoAudit.service')

describe('flattenJsonLd', () => {
  it('un objeto plano (sin @graph) se devuelve tal cual, envuelto en array', () => {
    const obj = { '@type': 'FAQPage', '@context': 'https://schema.org' }
    expect(flattenJsonLd(obj)).toEqual([obj])
  })

  it('desarma un wrapper @graph (Yoast/RankMath/AIOSEO) en sus entidades individuales', () => {
    const org = { '@type': ['AutoRental', 'Organization'], name: 'MDZ Rent a Car' }
    const site = { '@type': 'WebSite', name: 'MDZ Rent a Car' }
    const wrapper = { '@context': 'https://schema.org', '@graph': [org, site] }
    expect(flattenJsonLd(wrapper)).toEqual([org, site])
  })

  it('tolera un array en el nivel superior, mezclando objetos planos y con @graph', () => {
    const faq = { '@type': 'FAQPage' }
    const org = { '@type': 'Organization' }
    const wrapper = { '@graph': [org] }
    expect(flattenJsonLd([faq, wrapper])).toEqual([faq, org])
  })

  it('tolera entradas null/undefined dentro del array', () => {
    expect(flattenJsonLd([null, { '@type': 'WebSite' }])).toEqual([{ '@type': 'WebSite' }])
  })
})

describe('extractPageData — detección de schemas JSON-LD', () => {
  function htmlWithJsonLd(scripts) {
    const blocks = scripts.map(s => `<script type="application/ld+json">${JSON.stringify(s)}</script>`).join('\n')
    return `<html><head><title>Test</title>${blocks}</head><body><h1>Hola</h1><p>${'palabra '.repeat(60)}</p></body></html>`
  }

  it('detecta Organization/WebSite/Person aunque vengan dentro de un wrapper @graph (caso real: mdzrentacar.com)', () => {
    const html = htmlWithJsonLd([
      {
        '@context': 'https://schema.org',
        '@graph': [
          { '@type': ['AutoRental', 'Organization'], '@id': 'https://x.com/#organization', name: 'MDZ Rent a Car', aggregateRating: { '@type': 'AggregateRating', ratingValue: '4.5' } },
          { '@type': 'WebSite', '@id': 'https://x.com/#website', name: 'MDZ Rent a Car' },
          { '@type': 'Person', '@id': 'https://x.com/author/gaston/', name: 'Gastón' },
        ],
      },
      { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: [] },
    ])

    const data = extractPageData(html, 'https://x.com/')

    expect(data.schemaTypes).toEqual(expect.arrayContaining(['AutoRental', 'Organization', 'WebSite', 'Person', 'FAQPage']))
    // 4 entidades del @graph + 1 FAQPage suelto = 5 schemas, no 2 (los 2 <script> originales)
    expect(data.schemas).toHaveLength(4)
  })

  it('sigue funcionando con el formato "clásico" (un @type por bloque, sin @graph)', () => {
    const html = htmlWithJsonLd([
      { '@context': 'https://schema.org', '@type': 'Organization', name: 'Acme' },
      { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: [] },
    ])

    const data = extractPageData(html, 'https://x.com/')

    expect(data.schemaTypes).toEqual(expect.arrayContaining(['Organization', 'FAQPage']))
    expect(data.schemas).toHaveLength(2)
  })

  it('sin JSON-LD no rompe, devuelve arrays vacíos', () => {
    const data = extractPageData('<html><head><title>x</title></head><body><h1>Hola</h1></body></html>', 'https://x.com/')
    expect(data.schemas).toEqual([])
    expect(data.schemaTypes).toEqual([])
  })

  it('un bloque JSON-LD roto no tira abajo la extracción (try/catch por bloque)', () => {
    const html = `<html><head><title>x</title>
      <script type="application/ld+json">{ esto no es json }</script>
      <script type="application/ld+json">${JSON.stringify({ '@type': 'WebSite' })}</script>
      </head><body><h1>Hola</h1></body></html>`
    const data = extractPageData(html, 'https://x.com/')
    expect(data.schemaTypes).toEqual(['WebSite'])
  })
})

describe('extractPageData — orgFields (campos reales del Organization/LocalBusiness, para que la IA no los invente)', () => {
  function htmlWithJsonLd(scripts) {
    const blocks = scripts.map(s => `<script type="application/ld+json">${JSON.stringify(s)}</script>`).join('\n')
    return `<html><head><title>Test</title>${blocks}</head><body><h1>Hola</h1></body></html>`
  }

  it('null cuando no hay ningún schema Organization/LocalBusiness', () => {
    const html = htmlWithJsonLd([{ '@type': 'FAQPage' }])
    expect(extractPageData(html, 'https://x.com/').orgFields).toBeNull()
  })

  it('reporta true solo en los campos que realmente están presentes (caso real: Organization completo de mdzrentacar.com)', () => {
    const html = htmlWithJsonLd([{
      '@context': 'https://schema.org',
      '@graph': [{
        '@type': ['AutoRental', 'Organization'],
        name: 'MDZ Rent a Car',
        logo: { '@type': 'ImageObject', url: 'https://x.com/logo.png' },
        email: 'contacto@x.com',
        telephone: '+54 9 261 230-6787',
        address: { '@type': 'PostalAddress', streetAddress: 'Martín Zapata 355' },
        sameAs: ['https://facebook.com/x', 'https://instagram.com/x'],
        foundingDate: '2003',
        aggregateRating: { '@type': 'AggregateRating', ratingValue: '4.5' },
      }],
    }])
    expect(extractPageData(html, 'https://x.com/').orgFields).toEqual({
      name: true, logo: true, email: true, telephone: true,
      address: true, sameAs: true, foundingDate: true, aggregateRating: true,
    })
  })

  it('reporta false en los campos que realmente faltan, sin inventar', () => {
    const html = htmlWithJsonLd([{ '@type': 'Organization', name: 'Acme' }])
    expect(extractPageData(html, 'https://x.com/').orgFields).toEqual({
      name: true, logo: false, email: false, telephone: false,
      address: false, sameAs: false, foundingDate: false, aggregateRating: false,
    })
  })

  it('un sameAs vacío ([]) cuenta como ausente, no presente', () => {
    const html = htmlWithJsonLd([{ '@type': 'Organization', name: 'Acme', sameAs: [] }])
    expect(extractPageData(html, 'https://x.com/').orgFields.sameAs).toBe(false)
  })

  it('también reconoce LocalBusiness, no solo Organization', () => {
    const html = htmlWithJsonLd([{ '@type': 'LocalBusiness', name: 'Acme', telephone: '123' }])
    const fields = extractPageData(html, 'https://x.com/').orgFields
    expect(fields.name).toBe(true)
    expect(fields.telephone).toBe(true)
  })
})

describe('buildPrompt — AUTORÍA se agrega entre el home y las páginas extra (caso real: mdzrentacar.com)', () => {
  const NO_AUTHOR_HTML = '<html><head><title>Home</title></head><body><h1>Hola</h1></body></html>'
  const AUTHOR_HTML = '<html><head><title>Post</title></head><body><h1>Post</h1><span class="byline">Por Gastón</span></body></html>'
  const robotsData = { citation: [], training: [] }
  const llmsData = { exists: false, content: '' }
  const aiDiscovery = { sitemap: { exists: true, status: 200 } }

  it('el home sin autoría pero una página extra CON autoría: el prompt dice "detectada"', () => {
    const home = extractPageData(NO_AUTHOR_HTML, 'https://x.com/')
    const post = extractPageData(AUTHOR_HTML, 'https://x.com/post-real/')
    const prompt = buildPrompt('https://x.com/', home, robotsData, llmsData, aiDiscovery, '', null, [post], [])
    expect(prompt).toMatch(/AUTORÍA: detectada/)
  })

  it('ni el home ni las páginas extra tienen autoría: el prompt dice "NO detectada"', () => {
    const home = extractPageData(NO_AUTHOR_HTML, 'https://x.com/')
    const otherPage = extractPageData(NO_AUTHOR_HTML, 'https://x.com/otra/')
    const prompt = buildPrompt('https://x.com/', home, robotsData, llmsData, aiDiscovery, '', null, [otherPage], [])
    expect(prompt).toMatch(/AUTORÍA: NO detectada/)
  })

  it('sin páginas extra, usa solo el dato del home (comportamiento previo intacto)', () => {
    const home = extractPageData(AUTHOR_HTML, 'https://x.com/')
    const prompt = buildPrompt('https://x.com/', home, robotsData, llmsData, aiDiscovery, '', null, [], [])
    expect(prompt).toMatch(/AUTORÍA: detectada/)
  })
})

// Auditoría GEO #477 del proyecto 2 (home de mdzrentacar.com): inventó un horario que el
// sitio publica en el footer, propuso Article en la home, recomendó AggregateRating y
// sugirió enlazar a un organismo equivocado.
describe('buildPrompt / extractPageData — datos reales y lo que no se propone', () => {
  const {
    isHomePage, importantSchemaTypesFor, guardAiFacts,
  } = require('../../src/services/geoAudit.service')
  const robotsData = { citation: [], training: [] }
  const llmsData = { exists: false, content: '' }
  const aiDiscovery = { sitemap: { exists: true, status: 200 } }
  const HTML = `<html><head><title>MDZ</title></head><body>
    <header>Menú</header><main><h1>Alquiler de autos en Mendoza</h1><p>Retiro en el aeropuerto.</p></main>
    <footer>Oficina: Av. Siempreviva 742 · Lunes a domingo de 9 a 20 hs</footer></body></html>`

  it('el footer llega a la IA y al texto completo, aunque no al contenido principal', () => {
    const page = extractPageData(HTML, 'https://mdzrentacar.com/')
    expect(page.bodyText).not.toMatch(/9 a 20/)
    expect(page.footerText).toMatch(/de 9 a 20 hs/)
    expect(page.fullText).toMatch(/de 9 a 20 hs/)
    const prompt = buildPrompt('https://mdzrentacar.com/', page, robotsData, llmsData, aiDiscovery)
    expect(prompt).toMatch(/PIE DE PÁGINA[^\n]*\n[^\n]*de 9 a 20 hs/)
  })

  it('reconoce la home, también la de cada idioma', () => {
    expect(isHomePage('https://mdzrentacar.com/')).toBe(true)
    expect(isHomePage('https://mdzrentacar.com/en/')).toBe(true)
    expect(isHomePage('https://mdzrentacar.com/pt-br')).toBe(true)
    expect(isHomePage('https://mdzrentacar.com/blog/una-nota/')).toBe(false)
    expect(isHomePage('https://mdzrentacar.com/alquiler-auto-mendoza-aeropuerto/')).toBe(false)
  })

  it('en la home no se señala Article como faltante, en una nota sí', () => {
    expect(importantSchemaTypesFor('https://mdzrentacar.com/')).not.toContain('Article')
    expect(importantSchemaTypesFor('https://mdzrentacar.com/blog/nota/')).toContain('Article')
    const page = extractPageData(HTML, 'https://mdzrentacar.com/')
    const prompt = buildPrompt('https://mdzrentacar.com/', page, robotsData, llmsData, aiDiscovery)
    expect(prompt).toMatch(/ausentes EN ESTA PÁGINA: (?!.*Article)/)
    expect(prompt).toMatch(/es la HOME del sitio/)
  })

  it('prohíbe recomendar AggregateRating/Review y nombrar fuentes externas sin verificar', () => {
    const page = extractPageData(HTML, 'https://mdzrentacar.com/')
    const prompt = buildPrompt('https://mdzrentacar.com/', page, robotsData, llmsData, aiDiscovery)
    expect(prompt).toMatch(/NUNCA recomiendes agregar AggregateRating, Review ni reviewCount/)
    expect(prompt).not.toMatch(/complementar con Schema\.org Review\/AggregateRating/)
    expect(prompt).not.toMatch(/agregar Schema\.org AggregateRating\/Review estático/)
    expect(prompt).toMatch(/\{\{FUENTE_OFICIAL\}\}/)
  })

  it('guardAiFacts conserva el horario real del footer y reemplaza el inventado', () => {
    const page = extractPageData(HTML, 'https://mdzrentacar.com/')
    const site = { pageData: page, extraPages: [], napRows: [] }
    const out = guardAiFacts({
      items: [
        { action: 'Publicá los horarios (7-22 h, 365 días) y el tiempo de entrega (10-15 min).' },
        { action: 'Repetí el horario 9 a 20 hs en el hero.' },
      ],
      negativeSignals: [],
    }, site)
    expect(out.items[0].action).toBe('Publicá los horarios ([horario a confirmar], [horario a confirmar]) y el tiempo de entrega ([tiempo a confirmar]).')
    expect(out.items[1].action).toBe('Repetí el horario 9 a 20 hs en el hero.')
  })

  // Auditoría #507: el prompt ya lo prohibía y la IA igual lo propuso.
  it('en la home descarta los hallazgos que proponen Article o BreadcrumbList; en todas, los de reseñas', () => {
    const home = { url: 'https://mdzrentacar.com/', pageData: extractPageData(HTML, 'https://mdzrentacar.com/'), extraPages: [], napRows: [] }
    const out = guardAiFacts({
      items: [
        { title: 'Article schema y bylines ausentes en home', action: 'Agregá Article y BreadcrumbList en la home' },
        { title: 'Migas de pan', action: 'Sumá BreadcrumbList' },
        { title: 'Reseñas', action: 'Agregá AggregateRating con el promedio' },
        { title: 'FAQ sin schema', action: 'Agregá FAQPage' },
      ],
      negativeSignals: [],
    }, home)
    expect(out.items.map(i => i.title)).toEqual(['FAQ sin schema'])
    expect(out.dropped).toHaveLength(3)

    const nota = { ...home, url: 'https://mdzrentacar.com/blog/una-nota/' }
    const outNota = guardAiFacts({ items: [{ title: 'Article ausente', action: 'Agregá Article' }], negativeSignals: [] }, nota)
    expect(outNota.items).toHaveLength(1)
  })

  it('prohíbe afirmar servicios, coberturas y requisitos que no están en el sitio', () => {
    const page = extractPageData(HTML, 'https://mdzrentacar.com/')
    const prompt = buildPrompt('https://mdzrentacar.com/', page, robotsData, llmsData, aiDiscovery)
    expect(prompt).toMatch(/SERVICIOS, POLÍTICAS Y REQUISITOS/)
    expect(prompt).toMatch(/BreadcrumbList para páginas internas/)
  })
})

