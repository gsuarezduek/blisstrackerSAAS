/**
 * Atribución del origen de una conversación de WhatsApp — criterio ÚNICO.
 *
 * Dos fuentes, en este orden de prioridad:
 *   1. `referral` de Meta: el primer mensaje de alguien que tocó un anuncio
 *      click-to-WhatsApp (o una publicación con botón de WhatsApp) trae ese
 *      objeto en el webhook → `meta_ads`.
 *   2. El código "(ref: XXXXX)" que deja prellenado el link de seguimiento
 *      (GET /api/public/wa/:slug) → se busca el WhatsappClick y se clasifica
 *      con `classifyClick` según sus UTM / ids de clic / referrer.
 * Sin ninguna de las dos: `directo_desconocido`.
 *
 * Los orígenes son keys de `LEAD_ORIGINS` (salesCatalog.js): el mismo catálogo
 * que el origen de un Lead, así copiarlo al lead y contarlo en "Leads por
 * origen" (salesMetrics) no necesita traducción.
 *
 * Funciones puras (sin DB) — los efectos viven en services/whatsappAttribution.service.js.
 */

// Alfabeto del código corto: sin 0/O ni 1/I/L, que se confunden al leerlos.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const CODE_LENGTH = 5

// "(ref: ABC12)" — tolerante a espacios y minúsculas (el contacto puede tocar el texto).
const REF_RE = /\(\s*ref\s*:\s*([A-Za-z0-9]{4,6})\s*\)/i

const MAX_FIELD = 500
const MAX_URL = 1000

const PAID_MEDIUMS = new Set([
  'cpc', 'ppc', 'paid', 'paidsearch', 'paid_search', 'paid-search', 'sem',
  'paidsocial', 'paid_social', 'paid-social', 'cpm', 'display', 'ads', 'ad',
])
const GOOGLE_SOURCES = new Set(['google', 'adwords', 'googleads', 'google_ads', 'youtube'])
const META_SOURCES = new Set(['facebook', 'fb', 'instagram', 'ig', 'meta', 'messenger'])
const EMAIL_VALUES = new Set(['email', 'e-mail', 'mail', 'newsletter', 'mailing'])
const SOCIAL_SOURCES = new Set([
  'facebook', 'fb', 'instagram', 'ig', 'meta', 'linkedin', 'tiktok', 'twitter', 'x',
  'youtube', 'pinterest', 'threads', 'social',
])
const SOCIAL_MEDIUMS = new Set(['social', 'social-media', 'social_media', 'sm', 'organic_social', 'rrss'])

// Hosts de buscadores y de redes, para el referrer. Se compara contra el host
// sin "www." y por sufijo de dominio (l.instagram.com, lm.facebook.com, ...).
const SEARCH_DOMAINS = ['google', 'bing', 'yahoo', 'duckduckgo', 'ecosia', 'yandex', 'baidu', 'search.brave']
const SOCIAL_DOMAINS = [
  'instagram.com', 'facebook.com', 'fb.com', 'fb.me', 'messenger.com', 'linkedin.com', 'lnkd.in',
  'tiktok.com', 'twitter.com', 'x.com', 't.co', 'youtube.com', 'youtu.be', 'pinterest.com',
  'threads.net', 'threads.com',
]

function clean(value, max = MAX_FIELD) {
  if (value == null) return null
  const s = String(Array.isArray(value) ? value[0] : value).trim()
  return s ? s.slice(0, max) : null
}

function lower(value) {
  return value ? String(value).trim().toLowerCase() : ''
}

function hostOf(url) {
  if (!url) return ''
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return ''
  }
}

function isSearchHost(host) {
  if (!host) return false
  // google.com, google.com.ar, bing.com, search.yahoo.com, duckduckgo.com...
  return SEARCH_DOMAINS.some(d => host === `${d}.com` || host.startsWith(`${d}.`) || host.includes(`.${d}.`))
}

function isSocialHost(host) {
  if (!host) return false
  return SOCIAL_DOMAINS.some(d => host === d || host.endsWith(`.${d}`))
}

/** Código corto aleatorio (4-6 caracteres del alfabeto sin ambiguos). */
function generateCode(length = CODE_LENGTH, random = Math.random) {
  let out = ''
  for (let i = 0; i < length; i++) out += CODE_ALPHABET[Math.floor(random() * CODE_ALPHABET.length)]
  return out
}

/** Busca "(ref: XXXXX)" en el texto del mensaje. Devuelve el código en mayúsculas o null. */
function extractRefCode(text) {
  if (!text) return null
  const m = String(text).match(REF_RE)
  return m ? m[1].toUpperCase() : null
}

/** El texto sin el "(ref: XXXXX)" — para lo que lee el bot, que no tiene por qué comentarlo. */
function stripRefCode(text) {
  if (!text) return text
  return String(text).replace(new RegExp(REF_RE.source, 'gi'), '').replace(/\s{2,}/g, ' ').trim()
}

/**
 * Normaliza los parámetros del clic (query string del link de seguimiento).
 * Acepta tanto `utm_source` como `utmSource`. `referrer`/`landing` los manda
 * el snippet (primera visita); sin snippet, el caller usa el header Referer
 * como página de aterrizaje.
 */
function normalizeClickParams(query = {}) {
  const q = query || {}
  return {
    utmSource: clean(q.utm_source ?? q.utmSource),
    utmMedium: clean(q.utm_medium ?? q.utmMedium),
    utmCampaign: clean(q.utm_campaign ?? q.utmCampaign),
    utmTerm: clean(q.utm_term ?? q.utmTerm),
    utmContent: clean(q.utm_content ?? q.utmContent),
    gclid: clean(q.gclid),
    gbraid: clean(q.gbraid),
    wbraid: clean(q.wbraid),
    fbclid: clean(q.fbclid),
    referrer: clean(q.referrer ?? q.ref_url, MAX_URL),
    landingPage: clean(q.landing ?? q.landing_page ?? q.lp, MAX_URL),
  }
}

/**
 * Origen de un clic. Orden de prioridad:
 *   google_ads   gclid/gbraid/wbraid, o medio pago con fuente google
 *   meta_ads     medio pago con fuente facebook/instagram/meta
 *   email        utm_medium (o utm_source) email/newsletter
 *   organico     referrer de un buscador sin parámetros de anuncio (o utm_medium=organic)
 *   redes_sociales  fuente/referrer de una red, o fbclid sin señal de pago
 *   sitio_web    llegó por el link pero sin ninguna señal de canal (visita directa al sitio
 *                o un referrer que no es buscador ni red)
 */
function classifyClick(click = {}) {
  const source = lower(click.utmSource)
  const medium = lower(click.utmMedium)
  const paid = PAID_MEDIUMS.has(medium)

  if (click.gclid || click.gbraid || click.wbraid) return 'google_ads'
  if (paid && GOOGLE_SOURCES.has(source)) return 'google_ads'
  if (paid && META_SOURCES.has(source)) return 'meta_ads'
  if (EMAIL_VALUES.has(medium) || EMAIL_VALUES.has(source)) return 'email'

  const refHost = hostOf(click.referrer)
  if (medium === 'organic' || (!paid && isSearchHost(refHost))) return 'organico'
  if (SOCIAL_SOURCES.has(source) || SOCIAL_MEDIUMS.has(medium) || isSocialHost(refHost) || click.fbclid) {
    return 'redes_sociales'
  }
  return 'sitio_web'
}

/** El objeto `referral` de Meta, acotado y en camelCase. null si no trae nada útil. */
function normalizeReferral(raw) {
  if (!raw || typeof raw !== 'object') return null
  const r = {
    sourceType: clean(raw.source_type ?? raw.sourceType),
    sourceId: clean(raw.source_id ?? raw.sourceId),
    sourceUrl: clean(raw.source_url ?? raw.sourceUrl, MAX_URL),
    headline: clean(raw.headline),
    body: clean(raw.body, MAX_URL),
    mediaType: clean(raw.media_type ?? raw.mediaType),
    ctwaClid: clean(raw.ctwa_clid ?? raw.ctwaClid),
  }
  return Object.values(r).some(Boolean) ? r : null
}

/** Detalle que se guarda en la conversación (y se copia al lead) para un clic. */
function clickDetail(click) {
  const detail = { kind: 'click', code: click.code, clickedAt: click.createdAt || null }
  for (const k of ['utmSource', 'utmMedium', 'utmCampaign', 'utmTerm', 'utmContent', 'gclid', 'gbraid', 'wbraid', 'fbclid', 'referrer', 'landingPage']) {
    if (click[k]) detail[k] = click[k]
  }
  return detail
}

function referralDetail(referral) {
  const detail = { kind: 'meta_referral' }
  for (const [k, v] of Object.entries(referral)) if (v) detail[k] = v
  return detail
}

/**
 * Decide la atribución a partir del mensaje entrante. No toca la DB: recibe el
 * clic ya resuelto (si el mensaje traía un código que existe).
 * @returns {{ origin, source, detail, clickId } | null} null = no hay nada que atribuir
 *   (solo pasa cuando `allowFallback` es false y no hubo referral ni clic).
 */
function resolveAttribution({ referral, click, allowFallback }) {
  const ref = normalizeReferral(referral)
  if (ref) return { origin: 'meta_ads', source: 'meta_referral', detail: referralDetail(ref), clickId: null }
  if (click) return { origin: classifyClick(click), source: 'click', detail: clickDetail(click), clickId: click.id }
  if (allowFallback) return { origin: 'directo_desconocido', source: 'none', detail: null, clickId: null }
  return null
}

/**
 * ¿Se puede (re)escribir la atribución de esta conversación? Nunca si alguien la
 * corrigió a mano. Si ya tiene una, solo se reemplaza un `directo_desconocido`
 * automático por una señal real (el contacto mandó primero un "hola" y después
 * el mensaje con el código, o volvió por un anuncio).
 */
function canOverwrite(conversation) {
  if (!conversation) return true
  if (conversation.attributionManual) return false
  return !conversation.attributionOrigin || conversation.attributionOrigin === 'directo_desconocido'
}

/** Forma que ven la UI y los agentes (MCP). */
function presentAttribution(conversation) {
  if (!conversation?.attributionOrigin) return null
  return {
    origin: conversation.attributionOrigin,
    source: conversation.attributionSource || null,
    manual: Boolean(conversation.attributionManual),
    attributedAt: conversation.attributedAt || null,
    detail: conversation.attributionDetail || null,
  }
}

module.exports = {
  CODE_ALPHABET,
  CODE_LENGTH,
  generateCode,
  extractRefCode,
  stripRefCode,
  normalizeClickParams,
  classifyClick,
  normalizeReferral,
  clickDetail,
  resolveAttribution,
  canOverwrite,
  presentAttribution,
  hostOf,
}
