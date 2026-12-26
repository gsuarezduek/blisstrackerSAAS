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
 * comentarios (dicen cuándo opinó un cliente) ni las de WebSite (son del sitio entero).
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
    if (insideReview($, el) || insideComment($, el)) return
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

/** Quién ESCRIBIÓ el contenido: byline visible o `author` en el JSON-LD de la página. */
function detectAuthor($, schemas = []) {
  const byline = $('[rel="author"], [itemprop="author"], [class*="author"], [class*="byline"]')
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
    hasProfile: asArray(person.sameAs).length > 0,
  }
}

// ─── Reseñas en texto ─────────────────────────────────────────────────────────

const MIN_REVIEW_CHARS = 40

/**
 * Cuántas reseñas hay escritas en el HTML. Un widget de terceros llega como contenedor
 * vacío, así que lo que tiene texto adentro es legible sin JavaScript. Llamarla después
 * de sacar <script> y <style>.
 */
function countStaticReviews($) {
  const blocks = new Set()
  $('[class], [id], [itemprop], [itemtype]').each((_, el) => {
    if (!isReviewContainer($, el)) return
    $(el).find('li, article, blockquote, figure, p').addBack('li, article, blockquote, figure, p')
      .each((__, b) => {
        if ($(b).text().replace(/\s+/g, ' ').trim().length >= MIN_REVIEW_CHARS) blocks.add(b)
      })
  })
  // Una reseña suele ser li > blockquote > p: se cuenta el bloque de afuera, una vez.
  return [...blocks].filter(b => !$(b).parents().get().some(p => blocks.has(p))).length
}

module.exports = { extractDates, detectAuthor, findResponsiblePerson, countStaticReviews }
