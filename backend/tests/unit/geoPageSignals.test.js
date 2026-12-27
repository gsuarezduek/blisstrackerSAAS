const cheerio = require('cheerio')
const {
  extractDates, detectAuthor, findVisibleAuthor, findResponsiblePerson, countStaticReviews,
  mergeOrgFields, readFaqSchema, findAuthorityLinks, findSocialLinks, readHreflang,
} = require('../../src/lib/geoPageSignals')
const { isOrgLikeSchema } = require('../../src/lib/schemaOrgTypes')
const { extractPageData, buildPrompt } = require('../../src/services/geoAudit.service')

const NOW = new Date('2026-12-26T12:00:00Z')
const load = body => cheerio.load(`<html><body>${body}</body></html>`)

// La forma real de la home de mdzrentacar.com (auditorías #507 y #508).
const REVIEWS = `<section class="mdz-revs"><ul>
  <li><blockquote>Buenísima experiencia, alquilamos un Kwid por dos días para la montaña.</blockquote><footer>Cande · <time datetime="2026-12-20">20 dic</time></footer></li>
  <li><blockquote>Excelente atención, nos esperaron en el aeropuerto a la madrugada.</blockquote><footer>Pame · <time datetime="2026-10-06">6 oct</time></footer></li>
</ul></section>`
const MAP = '<iframe src="https://www.google.com/maps/embed?pb=1"></iframe>'
const ORG = { '@type': ['AutoRental', 'Organization'], '@id': '#org', name: 'MDZ', founder: { '@id': '#gaston' } }
const PERSON = { '@type': 'Person', '@id': '#gaston', name: 'Gastón', jobTitle: 'Director', sameAs: ['https://linkedin.com/in/x'] }

describe('extractDates', () => {
  test('lee datePublished y dateModified de WebPage y Article (subtipos incluidos)', () => {
    const out = extractDates(load(''), [{ '@type': 'WebPage', datePublished: '2023-07-05T15:19:40-03:00', dateModified: '2026-12-06T23:30:00-03:00' }], NOW)
    expect(out).toEqual({ hasDates: true, latestDate: '2026-12-06', dateSources: { schemaPublished: '2023-07-05', schemaModified: '2026-12-06', html: null } })
    expect(extractDates(load(''), [{ '@type': 'BlogPosting', datePublished: '2026-01-02' }], NOW).latestDate).toBe('2026-01-02')
  })

  test('la fecha del pie cuenta; las de reseñas y comentarios no', () => {
    const footer = '<footer><time datetime="2026-12-06">6 de diciembre</time></footer>'
    expect(extractDates(load(REVIEWS + footer), [], NOW).latestDate).toBe('2026-12-06')
    expect(extractDates(load(REVIEWS), [], NOW).hasDates).toBe(false)
    expect(extractDates(load('<ol class="comment-list"><li><time datetime="2026-12-01">x</time></li></ol>'), [], NOW).hasDates).toBe(false)
  })

  test('elige la más reciente, no la primera, e ignora futuras y horas sueltas', () => {
    const $ = load('<time datetime="2024-01-01">a</time><time datetime="2026-05-01">b</time><time datetime="2027-03-01">evento</time><time datetime="09:00">9 h</time>')
    expect(extractDates($, [], NOW).latestDate).toBe('2026-05-01')
  })

  test('WebSite no es una fecha de la página, y sin nada da false', () => {
    expect(extractDates(load(''), [{ '@type': 'WebSite', dateModified: '2026-12-06' }], NOW)).toMatchObject({ hasDates: false, latestDate: '' })
  })

  test('una nota en la categoría "reviews" conserva su fecha', () => {
    expect(extractDates(load('<article class="post category-reviews"><time datetime="2026-02-02">x</time></article>'), [], NOW).hasDates).toBe(true)
  })
})

describe('detectAuthor / findResponsiblePerson', () => {
  test('author en el JSON-LD cuenta como autoría', () => {
    expect(detectAuthor(load(''), [{ '@type': 'Article', author: { '@id': '#x' } }])).toBe(true)
    expect(detectAuthor(load('<a rel="author" href="/x">G</a>'), [])).toBe(true)
  })

  test('un founder es responsable, no autor', () => {
    expect(detectAuthor(load(''), [ORG, PERSON])).toBe(false)
    expect(findResponsiblePerson([ORG, PERSON], isOrgLikeSchema)).toEqual({ name: 'Gastón', jobTitle: 'Director', hasProfile: true })
  })

  test('también por worksFor; un Person suelto no alcanza', () => {
    const org = { '@type': 'Organization', '@id': '#o', name: 'X' }
    expect(findResponsiblePerson([org, { '@type': 'Person', name: 'Ana', worksFor: { '@id': '#o' } }], isOrgLikeSchema)?.name).toBe('Ana')
    expect(findResponsiblePerson([org, { '@type': 'Person', name: 'Ana' }], isOrgLikeSchema)).toBeNull()
  })

  test('el autor de una reseña no es el autor de la página', () => {
    expect(detectAuthor(load('<div class="review"><span class="review-author">Pepe</span></div>'), [])).toBe(false)
  })
})

describe('reseñas', () => {
  test('cuenta cada reseña una vez, y un widget vacío da cero', () => {
    expect(countStaticReviews(load(REVIEWS))).toBe(2)
    expect(countStaticReviews(load('<div class="reviews-widget"></div>'))).toBe(0)
  })

  test('el mapa de Google no es un widget de reseñas', () => {
    expect(extractPageData(`<body>${MAP}</body>`, 'https://x.com/').hasDynamicReviewWidget).toBe(false)
  })

  const prompt = html => buildPrompt('https://x.com/', extractPageData(html, 'https://x.com/'), { citation: [], training: [] }, { exists: false }, { sitemap: { exists: true } })

  test('el aviso de widget sale solo si no hay reseñas en texto', () => {
    const widget = '<div class="elfsight-app-1"></div>'
    expect(prompt(`<body>${widget}</body>`)).toMatch(/WIDGETS DINÁMICOS DE RESEÑAS DETECTADOS/)
    const both = prompt(`<body>${widget}${REVIEWS}</body>`)
    expect(both).not.toMatch(/WIDGETS DINÁMICOS DE RESEÑAS DETECTADOS/)
    expect(both).toMatch(/RESEÑAS EN TEXTO: 2 bloque/)
  })

  test('un AggregateRating solo no cuenta como reseñas legibles', () => {
    const ld = JSON.stringify({ '@type': 'Organization', name: 'X', aggregateRating: { ratingValue: 4.5 } })
    expect(prompt(`<head><script type="application/ld+json">${ld}</script></head><body></body>`)).toMatch(/RESEÑAS EN TEXTO: no se detectaron.*AggregateRating/)
  })
})

// Auditorías #510 (blissmkt.ar) y #511 (mdzrentacar.com).
describe('señales que daban falsos positivos', () => {
  const CARD = '<article class="bh2-post"><h3><a href="/nota">Una nota</a></h3><span class="post-author">Ana</span><time datetime="2026-09-01">1 sep</time></article>'

  test('la fecha y el autor de una nota listada no son los de la página', () => {
    expect(extractDates(load(CARD), [], NOW).hasDates).toBe(false)
    expect(findVisibleAuthor(load(CARD))).toBeNull()
    expect(findVisibleAuthor(load('<p><a rel="author" href="/n">Gastón, Director</a></p>'))).toBe('Gastón, Director')
  })

  test('suma los campos de los dos schemas del mismo negocio, y no los de otro', () => {
    const seo = { '@type': 'Organization', '@id': 'https://x.com/#organization', name: 'X', logo: 'l' }
    const own = { '@type': ['Organization', 'LocalBusiness'], '@id': 'https://x.com/#organization', name: 'X', email: 'h@x.com', sameAs: ['https://i.com/x'] }
    expect(mergeOrgFields([seo, own], isOrgLikeSchema)).toMatchObject({ logo: true, email: true, sameAs: true, address: false })
    expect(mergeOrgFields([seo, { ...own, '@id': '#cliente', name: 'Otra' }], isOrgLikeSchema)).toMatchObject({ email: false, sameAs: false })
  })

  test('el perfil del responsable puede estar en su otro nodo', () => {
    const org = { '@type': 'Organization', name: 'X', founder: { '@type': 'Person', name: 'Gastón' } }
    expect(findResponsiblePerson([org, { ...PERSON }], isOrgLikeSchema).hasProfile).toBe(true)
  })

  test('FAQPage: preguntas, con respuesta y visibles', () => {
    const faq = { '@type': 'FAQPage', mainEntity: [{ name: '¿A?', acceptedAnswer: { text: '<p>Sí</p>' } }, { name: '¿B?', acceptedAnswer: { text: '' } }] }
    expect(readFaqSchema([faq], 'Texto ¿A? Sí')).toEqual({ questions: 2, answered: 1, visible: 1 })
    expect(readFaqSchema([], 'x')).toBeNull()
  })

  test('fuentes oficiales por dominio, con las variantes de cada país', () => {
    const ok = ['https://www.arca.gob.ar/x', 'https://www.gub.uy/', 'https://www.gov.br/', 'https://sub.gob.mx/', 'https://www.cdc.gov/', 'https://www.uncuyo.edu.ar/']
    expect(findAuthorityLinks([...ok, 'https://gob.ar.estafa.com/', 'https://instagram.com/x', 'tel:123'])).toEqual(ok)
  })

  test('perfiles en redes, sin botones de compartir ni dominios parecidos', () => {
    const ok = ['https://www.instagram.com/blissmkt_/', 'http://linkedin.com/company/blissmkt/', 'https://www.youtube.com/@bliss_mkt', 'https://x.com/bliss']
    expect(findSocialLinks([...ok, 'https://www.facebook.com/sharer/sharer.php?u=x', 'https://twitter.com/intent/tweet?u=x', 'https://netflix.com/a', 'https://instagram.com/'])).toEqual(ok)
  })

  test('hreflang', () => {
    const $ = cheerio.load('<head><link rel="alternate" hreflang="es" href="https://x.com/"><link rel="alternate" hreflang="en" href="https://x.com/en/"><link rel="alternate" type="application/rss+xml" href="/feed"></head>')
    expect(readHreflang($)).toEqual([{ lang: 'es', href: 'https://x.com/' }, { lang: 'en', href: 'https://x.com/en/' }])
  })

  test('reseñas de Rich Plugins y Trustindex, sin contar dos veces la repetida', () => {
    const t = 'Buenísima experiencia, alquilamos un Kwid por dos días para la montaña.'
    const u = 'Rentamos nuestro carro y todo fue perfecto, la atención excelente.'
    expect(countStaticReviews(load(`<div class="grw-review"><span class="wp-google-text">${t}</span></div><div class="grw-review"><span class="wp-google-text"></span></div>`))).toBe(1)
    const ti = x => `<div class="ti-review-item"><div class="ti-review-text-container ti-review-content">${x}</div></div>`
    expect(countStaticReviews(load(`${REVIEWS}<pre class="ti-widget">${ti(t)}${ti(u)}${ti('Bien')}</pre>`))).toBe(3)
  })
})
