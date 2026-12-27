/**
 * Hallazgos que dan por ausente algo que el rastreo leyó. Los títulos son los de las
 * auditorías #510 (blissmkt.ar) y #511 (mdzrentacar.com).
 */
const { contradictionReason } = require('../../src/lib/geoContradictions')
const { extractPageData, guardAiFacts, buildPrompt } = require('../../src/services/geoAudit.service')

const PAGE = {
  canonical: 'https://x.com/', visibleAuthor: 'Gastón, Director', dateSources: { html: '2026-12-06' },
  authorityLinks: ['https://www.argentina.gob.ar/seguridadvial'], staticReviews: 3,
  orgFields: { email: true, sameAs: true, logo: true, foundingDate: false },
  faqSchema: { questions: 8, answered: 8, visible: 8 },
  hreflang: [{ lang: 'es', href: 'https://x.com/' }], socialLinks: ['https://instagram.com/x'],
}
const EMPTY = { canonical: '', visibleAuthor: null, dateSources: {}, authorityLinks: [], staticReviews: 0, orgFields: null, faqSchema: null, hreflang: [], socialLinks: [] }

const DENIED = [
  'Ausencia de autoría clara y atribución de expertos en secciones normativas',
  'Autoría no vinculada explícitamente a secciones normativas',
  'Fechas de publicación y actualización no visibles en contenido; solo en schema',
  'Frescura no comunicada visiblemente; solo en schema',
  'Enlaces salientes limitados a redes sociales; ausencia de citas a autoridades regulatorias',
  'Falta de referencias a organismos regulatorios en contenido normativo',
  'Falta de canonical explícito en meta tags (aunque está en JSON-LD)',
  'Schema Organization/LocalBusiness incompleto: falta email en contactPoint y sameAs (redes sociales verificadas)',
  'Sección FAQ presente pero sin estructura FAQPage schema robusto',
  'Schema FAQPage presente pero sin validación de completitud de campos',
  'Reseñas no rastreables: solo en un widget',
  'Canonical presente y correcto, pero sin hreflang para versiones en otros idiomas',
  'Falta de enlaces a redes sociales',
]

describe('contradictionReason', () => {
  test.each(DENIED)('descarta si la página lo tiene, lo deja si no: %s', title => {
    expect(contradictionReason({ title }, PAGE)).toBeTruthy()
    expect(contradictionReason({ title }, EMPTY)).toBeNull()
  })

  test.each([
    'Autor sin biografía ni credenciales',
    "Falta de rel='me' en enlaces a redes sociales y verificación de perfiles",
    'Estadísticas sin fecha ni fuente',
    'Falta de autoría en las notas del blog',
    'Fechas desactualizadas',
    'Domain Rating muy bajo (DR=6) reduce autoridad percibida en citas IA',
    'FAQ presente pero sin referencias explícitas a reguladores en respuestas',
    'Schema Organization incompleto: falta foundingDate y email',
    'Falta de respuesta del negocio a las reseñas',
    'Párrafos cortos en secciones de servicios; baja autonomía informativa',
  ])('no toca un hallazgo que puede ser cierto: %s', title => {
    expect(contradictionReason({ title }, PAGE)).toBeNull()
  })

  test('author solo en el JSON-LD no desmiente que falte la firma visible', () => {
    expect(contradictionReason({ title: 'Ausencia de autoría visible' }, { ...PAGE, visibleAuthor: null })).toBeNull()
  })
})

describe('guardAiFacts', () => {
  const HTML = `<html><head><link rel="canonical" href="https://x.com/"></head><body>
    <p>Operando desde 2003.</p><p class="sign"><a rel="author" href="/n">Gastón, Director</a></p></body></html>`
  const site = { url: 'https://x.com/', pageData: extractPageData(HTML, 'https://x.com/'), extraPages: [], napRows: [] }

  test('descarta lo desmentido, también en las señales negativas, y deja el motivo', () => {
    const out = guardAiFacts({
      items: [{ title: 'Falta de canonical explícito' }, { title: 'Párrafos cortos' }],
      negativeSignals: [{ title: 'Ausencia de autoría visible' }],
    }, site)
    expect(out.items.map(i => i.title)).toEqual(['Párrafos cortos'])
    expect(out.negativeSignals).toEqual([])
    expect(out.dropped).toHaveLength(2)
    expect(out.dropped[0].reason).toMatch(/contradice lo leído en el sitio/)
  })

  test('descarta lo que opina de prioridades del sitemap, no que falte el sitemap', () => {
    const out = guardAiFacts({
      items: [{ title: 'Sitemap presente pero sin prioridad explícita de páginas normativas' }, { title: 'Falta sitemap.xml' }],
      negativeSignals: [],
    }, site)
    expect(out.items.map(i => i.title)).toEqual(['Falta sitemap.xml'])
  })

  test('ningún {{TOKEN}} llega al resultado, los haya puesto la IA o el filtro', () => {
    const out = guardAiFacts({
      items: [{ title: 'x', severity: 'low', action: 'Enlazá {{FUENTE_OFICIAL}}. Menores de {{EDAD_MÍNIMA}}. Hay 780 reseñas.' }],
      negativeSignals: [],
    }, site)
    expect(out.items[0]).toMatchObject({
      severity: 'low',
      action: 'Enlazá [fuente oficial a confirmar]. Menores de [edad mínima a confirmar]. Hay [cantidad a confirmar] reseñas.',
    })
  })
})

describe('buildPrompt — las señales van como hechos', () => {
  test('hreflang y redes llegan aunque haya más de 10 enlaces antes', () => {
    const html = `<html><head><link rel="alternate" hreflang="en" href="https://x.com/en/"></head><body>
      ${Array.from({ length: 25 }, (_, i) => `<a href="https://otro${i}.com/">o</a>`).join('')}
      <footer><a href="https://www.instagram.com/bliss/">IG</a></footer></body></html>`
    const p = buildPrompt('https://x.com/', extractPageData(html, 'https://x.com/'), { citation: [], training: [] }, { exists: false }, { sitemap: { exists: true } })
    expect(p).toMatch(/HREFLANG[^\n]*presente — en: https:\/\/x\.com\/en\//)
    expect(p).toMatch(/REDES SOCIALES[^\n]*https:\/\/www\.instagram\.com\/bliss\//)
  })

  test('contenido más allá de los 4.000 caracteres, FAQ, fuentes oficiales, firma y canonical', () => {
    const faq = JSON.stringify({ '@type': 'FAQPage', mainEntity: [{ '@type': 'Question', name: '¿Edad mínima?', acceptedAnswer: { text: '18 años' } }] })
    const html = `<html><head><link rel="canonical" href="https://x.com/"><script type="application/ld+json">${faq}</script></head><body>
      <p>${'relleno '.repeat(700)}</p><p>¿Edad mínima? 18 años</p><a rel="author" href="/n">Gastón</a>
      <a href="https://www.argentina.gob.ar/seguridadvial">oficial</a></body></html>`
    const p = buildPrompt('https://x.com/', extractPageData(html, 'https://x.com/'), { citation: [], training: [] }, { exists: false }, { sitemap: { exists: true } })
    expect(p).toMatch(/¿Edad mínima\? 18 años/)
    expect(p).toMatch(/1 pregunta\(s\), 1 con respuesta \(acceptedAnswer\), 1 también en el texto/)
    expect(p).toMatch(/FUENTES OFICIALES[^\n]*: 1\n  • https:\/\/www\.argentina\.gob\.ar/)
    expect(p).toMatch(/firma VISIBLE en esta página: "Gastón"/)
    expect(p).toMatch(/<link rel="canonical"> en el <head> del HTML\): https:\/\/x\.com\//)
  })
})
