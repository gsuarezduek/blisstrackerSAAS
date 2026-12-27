// Señales de fechas, autoría, responsable y reseñas de una página, leídas del HTML
// (cheerio) y del JSON-LD ya desarmado (flattenJsonLd). Puro, sin red ni DB.
// Las usa extractPageData en services/geoAudit.service.js.
const { hasSchemaType } = require('./schemaOrgTypes')

const asArray = v => (Array.isArray(v) ? v : v == null ? [] : [v])

// ─── Contexto de reseña / comentario ──────────────────────────────────────────

const REVIEW_TOKEN_RE  = /(?:^|[_-])(?:reviews?|revs|rese[nñ]as?|testimonials?|testimonios?)(?:$|[_-])/i
const COMMENT_TOKEN_RE = /(?:^|[_-])(?:comments?|comentarios?)(?:$|[_-])/i
// WordPress pone la categoría de la nota como clase del <article> ("category-reviews"):
// eso habla del tema de la nota, no de que sea la reseña de un cliente.
const TAXONOMY_TOKEN_RE = /^(?:category|tag|type|post|page|menu)-/i
const PAGE_LEVEL_TAGS = new Set(['html', 'body', 'main'])

function matchesToken($el, re) {
  return `${$el.attr('class') ?? ''} ${$el.attr('id') ?? ''}`
    .split(/\s+/)
    .some(t => t && !TAXONOMY_TOKEN_RE.test(t) && re.test(t))
}

function isReviewContainer($, el) {
  if (PAGE_LEVEL_TAGS.has(el.name)) return false
  const $el = $(el)
  return matchesToken($el, REVIEW_TOKEN_RE)
    || /\breviews?\b/i.test($el.attr('itemprop') ?? '')
    || /schema\.org\/Review\b/i.test($el.attr('itemtype') ?? '')
}

function insideReview($, el) {
  return [el, ...$(el).parents().get()].some(n => isReviewContainer($, n))
}

function insideComment($, el) {
  return [el, ...$(el).parents().get()]
    .some(n => !PAGE_LEVEL_TAGS.has(n.name) && matchesToken($(n), COMMENT_TOKEN_RE))
}

// Tarjeta de una nota en un listado ("Últimas novedades" en la home): su fecha y su autor
// son de esa nota, no de la página que la lista. Se reconoce por ser un bloque corto con
// enlace y sin el H1; el <article> de una nota abierta tiene el H1 o mucho más texto.
const CARD_TOKEN_RE  = /(?:^|[_-])(?:post|card|entry|news|nota|blog)(?:$|[_-])/i
const MAX_CARD_CHARS = 600

function insidePostCard($, el) {
  return $(el).parents().get().some(n => {
    if (PAGE_LEVEL_TAGS.has(n.name)) return false
    const $n = $(n)
    return (n.name === 'article' || CARD_TOKEN_RE.test($n.attr('class') ?? ''))
      && $n.find('a[href]').length > 0
      && $n.find('h1').length === 0
      && $n.text().replace(/\s+/g, ' ').trim().length <= MAX_CARD_CHARS
  })
}

// ─── Fechas ───────────────────────────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000

// 'YYYY-MM-DD', o null si no es una fecha con año o si es futura (la de un evento o una
// reserva no dice cuándo se publicó la página). Un día de margen por las zonas horarias.
function normalizeDate(raw, now) {
  const s = String(raw ?? '').trim()
  if (!/\d{4}/.test(s)) return null
  const ms = Date.parse(s)
  if (Number.isNaN(ms) || ms > now.getTime() + DAY_MS) return null
  // Si ya viene en ISO se respeta el día escrito, sin pasarlo a UTC.
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : new Date(ms).toISOString().slice(0, 10)
}

const maxDate = dates => dates.filter(Boolean).sort().at(-1) ?? null

/**
 * Fechas de publicación/actualización de la PÁGINA. Hay que llamarla antes de sacar el
 * <footer>: ahí suele estar el "Actualizado el…". No cuentan las de reseñas y
 * comentarios (dicen cuándo opinó un cliente), las de las notas listadas ni las de WebSite (son del sitio entero).
 */
function extractDates($, schemas = [], now = new Date()) {
  const pageNodes = schemas.filter(s =>
    hasSchemaType(s?.['@type'], 'WebPage') || hasSchemaType(s?.['@type'], 'Article'))
  const fromSchema = key => maxDate(pageNodes.flatMap(n => asArray(n[key])).map(d => normalizeDate(d, now)))
  const schemaPublished = fromSchema('datePublished')
  const schemaModified  = fromSchema('dateModified')

  const html = []
  let unparsed = '' // "6 de diciembre de 2026" sin datetime: hay fecha, aunque no se pueda ordenar
  $('time[datetime], [itemprop="datePublished"], [itemprop="dateModified"]').each((_, el) => {
    if (insideReview($, el) || insideComment($, el) || insidePostCard($, el)) return
    const $el = $(el)
    const raw = $el.attr('datetime') ?? $el.attr('content') ?? $el.text().trim()
    const date = normalizeDate(raw, now)
    if (date) html.push(date)
    else if (!unparsed && /\d{4}/.test(raw) && Number.isNaN(Date.parse(raw))) unparsed = raw
  })
  const htmlDate = maxDate(html)

  const latest = maxDate([schemaPublished, schemaModified, htmlDate])
  return {
    hasDates:   !!(latest || unparsed),
    latestDate: latest ?? unparsed,
    dateSources: { schemaPublished, schemaModified, html: htmlDate ?? (unparsed || null) },
  }
}

// ─── Autoría y responsable ────────────────────────────────────────────────────

const BYLINE_SELECTOR = '[rel="author"], [itemprop="author"], [class*="author"], [class*="byline"]'

/**
 * Texto de la firma que ve quien lee la página, o null. Es más estricto que detectAuthor,
 * que también da por buena la autoría declarada solo en el JSON-LD.
 */
function findVisibleAuthor($) {
  for (const el of $(BYLINE_SELECTOR).get()) {
    if (insideReview($, el) || insideComment($, el) || insidePostCard($, el)) continue
    const text = $(el).text().replace(/\s+/g, ' ').trim()
    if (text) return text.slice(0, 120)
  }
  return null
}

/** Quién ESCRIBIÓ el contenido: byline visible o `author` en el JSON-LD de la página. */
function detectAuthor($, schemas = []) {
  const byline = $(BYLINE_SELECTOR)
    .get().some(el => !insideReview($, el) && !insideComment($, el))
  if (byline) return true
  return schemas
    .filter(s => hasSchemaType(s?.['@type'], 'WebPage') || hasSchemaType(s?.['@type'], 'Article'))
    .flatMap(s => asArray(s.author))
    .some(a => (typeof a === 'string' ? a.trim() : a?.name || a?.['@id']))
}

/**
 * Quién está DETRÁS del negocio: un Person vinculado a la organización (founder, employee
 * o worksFor). Es otra señal que la autoría: que la empresa tenga un director identificado
 * no dice quién escribió la página. null si no hay.
 */
function findResponsiblePerson(schemas = [], isOrg) {
  const byId = new Map(schemas.filter(s => s?.['@id']).map(s => [s['@id'], s]))
  const resolve = ref => {
    const id = typeof ref === 'string' ? ref : ref?.['@id']
    return byId.get(id) ?? (typeof ref === 'object' ? ref : null)
  }
  const isPerson = n => hasSchemaType(n?.['@type'], 'Person') && !!n.name

  const orgs = schemas.filter(isOrg)
  const linked = orgs.flatMap(o => [...asArray(o.founder), ...asArray(o.employee)]).map(resolve)
  const working = schemas.filter(s => isPerson(s)
    && asArray(s.worksFor).map(resolve).some(o => o && isOrg(o)))
  const person = [...linked, ...working].find(isPerson)
  if (!person) return null
  return {
    name:       String(person.name),
    jobTitle:   asArray(person.jobTitle).filter(t => typeof t === 'string').join(', ') || null,
    // La misma persona puede estar en dos nodos: el founder de la organización sin sameAs y
    // el Person del plugin de SEO con sus perfiles (blissmkt.ar, #510).
    hasProfile: [person, ...schemas.filter(s => isPerson(s) && s.name === person.name)]
      .some(p => asArray(p.sameAs).length > 0),
  }
}

// ─── Entidad del negocio ──────────────────────────────────────────────────────

/**
 * Qué campos tiene el schema del negocio, sumando todos los nodos que hablan de la misma
 * entidad. Un sitio suele tener dos: el del plugin de SEO y uno propio más completo. Mirar
 * solo el primero daba por faltantes el email y el sameAs que estaban en el segundo
 * (blissmkt.ar, #510). Otra organización (un cliente, un partner) no se mezcla.
 */
function mergeOrgFields(schemas = [], isOrg) {
  const orgs = schemas.filter(isOrg)
  if (!orgs.length) return null
  const [main] = orgs
  const key = v => (typeof v === 'string' ? v.trim().toLowerCase().replace(/\/+$/, '') : '')
  const same = f => o => !!key(main[f]) && key(o[f]) === key(main[f])
  const nodes = orgs.filter(o => o === main || same('@id')(o) || same('name')(o) || same('url')(o))
  const has = f => nodes.some(n => asArray(n[f]).some(Boolean))
  return {
    name:            has('name'),
    logo:            has('logo'),
    email:           has('email') || nodes.some(n => asArray(n.contactPoint).some(c => c?.email)),
    telephone:       has('telephone'),
    address:         has('address'),
    sameAs:          has('sameAs'),
    foundingDate:    has('foundingDate'),
    aggregateRating: has('aggregateRating'),
  }
}

// ─── FAQ ──────────────────────────────────────────────────────────────────────

const plain = s => String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()

/**
 * Preguntas del FAQPage: cuántas hay, cuántas traen respuesta y cuántas se leen también en
 * el texto de la página. null si no hay FAQPage.
 */
function readFaqSchema(schemas = [], pageText = '') {
  const nodes = schemas.filter(s => asArray(s?.['@type']).includes('FAQPage'))
  if (!nodes.length) return null
  const questions = nodes.flatMap(n => asArray(n.mainEntity)).filter(q => q?.name)
  const text = plain(pageText).toLowerCase()
  return {
    questions: questions.length,
    answered:  questions.filter(q => asArray(q.acceptedAnswer).some(a => plain(a?.text))).length,
    visible:   questions.filter(q => text.includes(plain(q.name).toLowerCase())).length,
  }
}

// ─── Enlaces a fuentes oficiales ──────────────────────────────────────────────

// Gobierno y universidades por dominio. Hay que contemplar las variantes por país: .gob.ar,
// .gob.mx, .gub.uy, .gov.br… y no solo .gov/.edu. Medios y cámaras no se pueden reconocer
// por el dominio: eso lo evalúa la IA.
const AUTHORITY_HOST_RE = /\.(?:gov|edu|mil|int)$|\.(?:gob|gov|gub|gouv|govt|edu|mil)\.[a-z]{2}$|\.(?:go|ac)\.(?:jp|kr|th|id|cr|uk|nz|za|il)$|(?:^|\.)europa\.eu$|\.gouv\.fr$/i

function findAuthorityLinks(links = []) {
  return [...new Set(links)].filter(u => {
    try { return AUTHORITY_HOST_RE.test(new URL(u).hostname) } catch { return false }
  })
}

// ─── Reseñas en texto ─────────────────────────────────────────────────────────

const MIN_REVIEW_CHARS = 40

// Plugins que escriben la reseña en un span o un div y no en un li/p/blockquote:
// "Rich Plugins" de Google Reviews (grw/wp-google) y Trustindex (ti).
const PLUGIN_REVIEW_TEXT = '.wp-google-text, .ti-review-text-container, .ti-review-item .ti-review-content'

// Para reconocer la misma reseña mostrada dos veces, aunque cambien comillas o saltos.
const reviewKey = text => text.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '').slice(0, 50)

/**
 * Cuántas reseñas DISTINTAS hay escritas en el HTML. Un widget que carga por JavaScript
 * llega como contenedor vacío, así que lo que tiene texto adentro es legible sin él.
 * Llamarla después de sacar <script> y <style>.
 */
function countStaticReviews($) {
  const textOf = b => $(b).text().replace(/\s+/g, ' ').trim()
  const blocks = new Set($(PLUGIN_REVIEW_TEXT).get().filter(b => textOf(b).length >= MIN_REVIEW_CHARS))
  $('[class], [id], [itemprop], [itemtype]').each((_, el) => {
    if (!isReviewContainer($, el)) return
    $(el).find('li, article, blockquote, figure, p').addBack('li, article, blockquote, figure, p')
      .each((__, b) => {
        // Si el bloque envuelve el texto de un plugin, ya está contado por ese texto.
        if (textOf(b).length >= MIN_REVIEW_CHARS && !$(b).find(PLUGIN_REVIEW_TEXT).length) blocks.add(b)
      })
  })
  // Una reseña suele ser li > blockquote > p: se cuenta el bloque de afuera, una vez.
  const outer = [...blocks].filter(b => !$(b).parents().get().some(p => blocks.has(p)))
  // La clave sale de la cita si hay: el li también trae el nombre y las estrellas.
  return new Set(outer.map(b => {
    const quote = $(b).find('blockquote').first()
    return reviewKey(quote.length ? textOf(quote) : textOf(b))
  })).size
}

// ─── Redes sociales e idiomas ─────────────────────────────────────────────────

const SOCIAL_HOST_RE = /(?:^|\.)(?:instagram|facebook|linkedin|tiktok|youtube|twitter|x|threads|pinterest)\.(?:com|net)$/i
// Botones de compartir: llevan a la red, pero no al perfil del negocio.
const SHARE_PATH_RE  = /\/(?:sharer?|share-offsite|sharearticle|intent|dialog)\b|\/pin\/create\b/i

/** Enlaces de la página a perfiles en redes, sin los botones de compartir. */
function findSocialLinks(links = []) {
  return [...new Set(links)].filter(u => {
    try {
      const { hostname, pathname } = new URL(u)
      return SOCIAL_HOST_RE.test(hostname) && pathname !== '/' && !SHARE_PATH_RE.test(pathname)
    } catch { return false }
  })
}

/** Versiones de idioma declaradas con <link rel="alternate" hreflang>. */
function readHreflang($) {
  return $('link[hreflang][href]').get()
    .map(el => ({ lang: $(el).attr('hreflang').trim(), href: $(el).attr('href').trim() }))
    .filter(h => h.lang && h.href)
}

module.exports = {
  extractDates, detectAuthor, findVisibleAuthor, findResponsiblePerson, countStaticReviews,
  mergeOrgFields, readFaqSchema, findAuthorityLinks, findSocialLinks, readHreflang,
}
