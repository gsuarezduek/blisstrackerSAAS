const cheerio   = require('cheerio')
const prisma    = require('../lib/prisma')
const { runScope, chainPeriod } = require('../lib/jobRuns')
const { MARKETING_PROJECT_WHERE } = require('../lib/projectModules')
const { logTokens } = require('../lib/logTokens')
const { assertPublicUrl, fetchPublicUrl } = require('../lib/safeUrl')
const { normalizeInternal, crawlSite } = require('../lib/siteCrawler')
const { parseLooseJson } = require('../lib/jsonRepair')
const { isOrgLikeSchema, missingSchemaTypes } = require('../lib/schemaOrgTypes')
const { buildBusinessFacts, formatBusinessFactsBlock } = require('../lib/businessFacts')
const { guardAuditFacts, humanizePlaceholders } = require('../lib/geoFactGuard')
const { contradictionReason } = require('../lib/geoContradictions')
const { METHODOLOGY_VERSION, normalizeComponents, computeGeoScore } = require('../lib/geoScore')
const {
  extractDates, detectAuthor, findVisibleAuthor, findResponsiblePerson, countStaticReviews,
  mergeOrgFields, readFaqSchema, findAuthorityLinks, findSocialLinks, readHreflang,
} = require('../lib/geoPageSignals')

const { anthropic } = require('../lib/claude')

// ─── Fetch helpers ────────────────────────────────────────────────────────────

async function fetchPage(url) {
  const res = await fetchPublicUrl(url, {
    timeout: 15000,
    headers: { 'User-Agent': 'BlissTrackerBot/1.0 (+https://blisstracker.app)' },
  })
  return res.data
}

async function fetchRobotsTxt(origin) {
  try {
    const res = await fetchPublicUrl(`${origin}/robots.txt`, { timeout: 8000 })
    return res.data
  } catch { return '' }
}

async function fetchLlmsTxt(origin) {
  try {
    const res = await fetchPublicUrl(`${origin}/llms.txt`, { timeout: 8000 })
    return { exists: true, content: res.data?.slice(0, 3000) ?? '' }
  } catch { return { exists: false, content: '' } }
}

// Nota (metodología v2, 2026): se dejó de chequear /.well-known/ai.txt y
// /ai/summary.json — no son estándares adoptados por nadie (ninguna IA los lee),
// a diferencia de /sitemap.xml que sí es real y relevante para crawl discovery.
async function fetchAiDiscovery(origin) {
  try {
    const res = await fetchPublicUrl(`${origin}/sitemap.xml`, { timeout: 6000 })
    return { sitemap: { exists: true, status: res.status } }
  } catch {
    return { sitemap: { exists: false } }
  }
}

// Descubrimiento de un post de blog real vía sitemap — caso real detectado en
// producción (mdzrentacar.com): el blog ("Guía") SÍ está linkeado desde el menú
// principal, pero como hub/listado (sin autoría propia); los posts individuales
// con autoría real (byline, schema Person) están un nivel más abajo, y
// pickExtraSeeds solo mira los internalLinks del HOME (1 hop) — así que un post
// nunca entra como semilla aunque el sitio tenga blog activo. Yoast/RankMath/
// AIOSEO generan sitemaps por tipo de contenido (post-sitemap.xml) listados desde
// un sitemap índice y ordenados por fecha de publicación (más reciente primero) —
// forma barata y genérica de encontrar un post real sin depender de cuántos hops
// hace falta para llegar desde el home.
async function fetchRecentBlogPostUrl(origin) {
  try {
    const res = await fetchPublicUrl(`${origin}/sitemap.xml`, {
      timeout: 6000,
      validateStatus: s => s >= 200 && s < 300,
    })
    const $ = cheerio.load(res.data, { xmlMode: true })
    const sitemapLocs = $('sitemap > loc').map((_, el) => $(el).text()).get()
    const postSitemapUrl = sitemapLocs.find(u => /post-sitemap/i.test(u))

    if (!postSitemapUrl) {
      // Sin sitemap índice (sitio sin separar por tipo de contenido): usar las
      // URLs del propio sitemap, descartando las que claramente no son posts.
      const flatLocs = $('url > loc').map((_, el) => $(el).text()).get()
      return flatLocs.find(u => !/\/(category|tag|page|author|wp-content)\//i.test(u)) ?? null
    }

    const postRes = await fetchPublicUrl(postSitemapUrl, {
      timeout: 6000,
      validateStatus: s => s >= 200 && s < 300,
    })
    const $$ = cheerio.load(postRes.data, { xmlMode: true })
    return $$('url > loc').first().text() || null
  } catch {
    return null
  }
}

// Los plugins de SEO más comunes en WordPress (Yoast, RankMath, All in One SEO)
// emiten UN SOLO <script type="application/ld+json"> con `{"@context":...,
// "@graph":[ {...}, {...} ]}` en vez de un bloque por entidad — cada elemento de
// `@graph` es su propio schema (Organization, WebSite, Person, etc.) con su propio
// `@type`, pero el objeto contenedor no tiene `@type` propio. Sin desarmar esto,
// `schemas.flatMap(s => s['@type'])` nunca ve esos tipos y el análisis reporta
// "ausente" un schema que en realidad está completo — bug real detectado en
// producción (mdzrentacar.com: Organization/WebSite/Person/AggregateRating
// presentes y completos, reportados como ausentes).
function flattenJsonLd(parsed) {
  const items = Array.isArray(parsed) ? parsed : [parsed]
  const out = []
  for (const item of items) {
    if (item && Array.isArray(item['@graph'])) out.push(...item['@graph'])
    else if (item) out.push(item)
  }
  return out
}

// Cuánto del contenido principal lee la IA. Con 4.000 caracteres leía un tercio de una home
// comercial (14.287 en mdzrentacar.com, 12.232 en blissmkt.ar) y daba por ausentes la FAQ,
// los requisitos y la firma, que están más abajo (#510 y #511).
const MAIN_TEXT_CHARS = 16000

function extractPageData(html, url) {
  const $ = cheerio.load(html)
  const origin = new URL(url).origin

  const title       = $('title').first().text().trim()
  const description = $('meta[name="description"]').attr('content') ?? ''
  const canonical   = $('link[rel="canonical"]').attr('href') ?? ''
  const langAttr    = $('html').attr('lang') ?? ''

  // Meta robots — noindex/nofollow
  const robotsMeta  = $('meta[name="robots"], meta[name="googlebot"]').map((_, el) => $(el).attr('content') ?? '').get().join(',')
  const isNoindex   = /noindex/i.test(robotsMeta)
  const isNofollow  = /nofollow/i.test(robotsMeta)

  const h1 = $('h1').map((_, el) => $(el).text().trim()).get()
  const h2 = $('h2').map((_, el) => $(el).text().trim()).get().slice(0, 10)
  const h3 = $('h3').map((_, el) => $(el).text().trim()).get().slice(0, 10)

  // JSON-LD schemas — must extract BEFORE removing script tags
  const schemas = []
  $('script[type="application/ld+json"]').each((_, el) => {
    try { schemas.push(...flattenJsonLd(JSON.parse($(el).html()))) } catch {}
  })
  // Handle both "@type": "X" and "@type": ["X", "Y"]
  const schemaTypes = schemas.flatMap(s =>
    Array.isArray(s['@type']) ? s['@type'] : (s['@type'] ? [s['@type']] : [])
  ).filter(Boolean)

  // El prompt solo le pasaba a la IA la LISTA de tipos presentes (Organization, WebSite,
  // etc.), nunca el contenido de sus campos — eso la llevaba a "adivinar" qué faltaba
  // (logo/email/sameAs/foundingDate) en vez de leer datos reales, inventando huecos que
  // no existían (bug real detectado en producción: mdzrentacar.com tiene los 4 campos
  // completos y el análisis igual reportó "incompleto"). Extraemos presencia real de
  // campos clave para que la IA solo pueda afirmar lo que efectivamente está ausente.
  // Por subtipo, no por igualdad exacta (ver lib/schemaOrgTypes.js): un `AutoRental`
  // ES un LocalBusiness, y comparar contra el nombre exacto hacía que el análisis
  // concluyera que el sitio no tenía schema de negocio.
  const orgFields = mergeOrgFields(schemas, isOrgLikeSchema)

  // Dynamic widget detection — must run BEFORE removing scripts/iframes
  // These load content via JS so cheerio sees them as empty, but they ARE present
  // Google Maps NO va acá: el iframe de Maps es el mapa de ubicación, no muestra reseñas.
  // Con él en la lista, la auditoría decía que las reseñas de mdzrentacar.com estaban "en
  // un iframe no rastreable" cuando están escritas en el HTML (#507 y #508).
  const REVIEW_WIDGET_PATTERNS = [
    { pattern: /elfsight/i,            label: 'Elfsight widget' },
    { pattern: /widget\.trustpilot/i, label: 'Trustpilot widget' },
    { pattern: /reviews\.io/i,        label: 'Reviews.io widget' },
    { pattern: /birdeye\.com/i,        label: 'Birdeye widget' },
    { pattern: /podium\.com/i,         label: 'Podium widget' },
    { pattern: /grade\.us/i,           label: 'Grade.us widget' },
    { pattern: /reviewtrackers/i,      label: 'ReviewTrackers widget' },
    { pattern: /senja\.io/i,           label: 'Senja widget' },
    { pattern: /testimonial\.to/i,     label: 'Testimonial.to widget' },
  ]
  const dynamicWidgets = []
  // Check iframes
  $('iframe').each((_, el) => {
    const src = $(el).attr('src') ?? ''
    for (const { pattern, label } of REVIEW_WIDGET_PATTERNS) {
      if (pattern.test(src)) { dynamicWidgets.push(label); break }
    }
  })
  // Check scripts
  $('script[src]').each((_, el) => {
    const src = $(el).attr('src') ?? ''
    for (const { pattern, label } of REVIEW_WIDGET_PATTERNS) {
      if (pattern.test(src)) { dynamicWidgets.push(label); break }
    }
  })
  // Check div class/id patterns (Elfsight and similar inject via class)
  $('[class*="elfsight"], [class*="trustpilot"], [class*="reviews-widget"], [id*="reviews-widget"]').each(() => {
    if (!dynamicWidgets.includes('Elfsight widget')) dynamicWidgets.push('widget de reseñas embebido')
  })
  const hasDynamicReviewWidget = dynamicWidgets.length > 0

  // Word count before removing elements
  const wordCount = $('body').text().replace(/\s+/g, ' ').trim().split(' ').length

  // SPA/CSR detection: if raw HTML has barely any text, the site likely renders via JS
  const likelySPA = wordCount < 150 && h1.length === 0 && schemas.length === 0

  // Enlaces — ANTES de remover nav/footer/header: "Contacto"/"Sobre nosotros" casi
  // siempre se linkean solo desde el menú o el pie, nunca desde el cuerpo del
  // artículo. Extraerlos después de la limpieza (como antes) los hacía invisibles
  // para pickExtraSeeds/NAP_PAGE_PATTERN — bug real detectado en producción
  // (mdzrentacar.com: "Contacto" solo vive en <header>/<nav>/<footer>, nunca se
  // rastreaba como página extra aunque matcheaba el patrón NAP).
  const externalLinks = []
  const internalLinks = []
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href')
    if (!href || href.startsWith('#') || href.startsWith('mailto:')) return
    try {
      const abs = new URL(href, origin)
      if (abs.href.startsWith(origin)) {
        // Sin query/hash: variantes como "?view=cardetails&carid=1..28" del mismo
        // listado de autos son la MISMA página en 28 versiones — sin esto, llenaban
        // el cupo de 20 e invisibilizaban páginas realmente distintas (ej.
        // "sobre-nosotros") — bug real detectado en producción (mdzrentacar.com).
        abs.search = ''
        abs.hash = ''
        internalLinks.push(abs.href)
      } else {
        externalLinks.push(abs.href)
      }
    } catch {}
  })

  // El pie de página es donde casi todos los sitios ponen horarios, dirección y teléfono,
  // y se borraba antes de armar el texto para la IA: por eso nunca vio el horario real
  // (9 a 20 h) y escribió uno inventado (7-22 h, auditoría #477 del proyecto 2). Va aparte
  // y acotado. `fullText` es la fuente contra la que geoFactGuard valida los datos duros
  // de la respuesta: tiene que incluir header y footer.
  $('script, style, noscript').remove()
  // Antes de sacar el footer: el "Actualizado el…" suele vivir ahí.
  const { hasDates, latestDate, dateSources } = extractDates($, schemas)
  const staticReviews = countStaticReviews($)
  const fullText   = $('body').text().replace(/\s+/g, ' ').trim().slice(0, 30000)
  // El <footer> de cada reseña (nombre y fecha) no es el pie de la página.
  const footerText = $('footer').filter((_, el) => !$(el).closest('li, blockquote, figure, article').length).text().replace(/\s+/g, ' ').trim().slice(0, 800)
  $('nav, footer, header, aside').remove()
  const mainText = $('body').text().replace(/\s+/g, ' ').trim()
  const bodyText = mainText.slice(0, MAIN_TEXT_CHARS)

  // Open Graph / Twitter
  const ogTitle       = $('meta[property="og:title"]').attr('content') ?? ''
  const ogDescription = $('meta[property="og:description"]').attr('content') ?? ''
  const ogImage       = $('meta[property="og:image"]').attr('content') ?? ''
  const twitterCard   = $('meta[name="twitter:card"]').attr('content') ?? ''

  // RSS / Atom feed
  const rssLink = $('link[type="application/rss+xml"], link[type="application/atom+xml"]').attr('href') ?? ''

  // FAQ sections
  const hasFaq = $('[itemtype*="FAQPage"], [class*="faq"], [id*="faq"]').length > 0
    || schemaTypes.includes('FAQPage')

  // Author / E-E-A-T signals
  const hasAuthor         = detectAuthor($, schemas)
  const visibleAuthor     = findVisibleAuthor($)
  const responsiblePerson = findResponsiblePerson(schemas, isOrgLikeSchema)

  // Statistics detection
  const statsMatches = (bodyText.match(/\d+[\.,]?\d*\s*(%|€|\$|mil\b|millones|billion|million|usuarios|clientes|clients)/gi) ?? []).length

  return {
    title, description, canonical, langAttr, wordCount,
    isNoindex, isNofollow, likelySPA,
    h1, h2, h3, bodyText, fullText, footerText,
    contentTruncated: mainText.length > MAIN_TEXT_CHARS,
    faqSchema: readFaqSchema(schemas, fullText),
    authorityLinks: findAuthorityLinks(externalLinks),
    socialLinks: findSocialLinks(externalLinks),
    hreflang: readHreflang($),
    schemas, schemaTypes, orgFields,
    hasAuthor, visibleAuthor, responsiblePerson, hasDates, latestDate, dateSources,
    staticReviews, hasDynamicReviewWidget, dynamicWidgets: [...new Set(dynamicWidgets)],
    og: { title: ogTitle, description: ogDescription, image: ogImage },
    twitterCard, rssLink, hasFaq, statsMatches,
    internalLinks: [...new Set(internalLinks)].slice(0, 20),
    externalLinks: [...new Set(externalLinks)].slice(0, 20),
  }
}

// ─── Multi-página (#4/#9) — home + páginas donde suele vivir el NAP ───────────
// Un BFS genérico no garantiza tocar "Contacto" dentro de pocas páginas (el home
// casi nunca tiene NAP), así que se priorizan patrones de URL típicos por sobre el
// orden de descubrimiento.
const NAP_PAGE_PATTERN = /\/(contact|contacto|about|about-us|sobre-nosotros|nosotros|quienes-somos|ubicacion|location|donde-estamos)\/?$/i

// A partir de los internalLinks ya extraídos del home, devuelve hasta `max` URLs
// candidatas para crawlear, con las que matchean patrones de NAP primero.
function pickExtraSeeds(homeInternalLinks, seedUrl, origin, max) {
  const normalizedSeed = normalizeInternal(seedUrl, seedUrl, origin) || seedUrl
  const normalized = homeInternalLinks
    .map(u => normalizeInternal(u, seedUrl, origin))
    .filter(u => u && u !== normalizedSeed) // el home ya es la semilla principal, no gastar un slot repitiéndolo
  const priority = normalized.filter(u => NAP_PAGE_PATTERN.test(new URL(u).pathname))
  const rest     = normalized.filter(u => !priority.includes(u))
  return [...new Set([...priority, ...rest])].slice(0, max)
}

// Extrae name/telephone/address de los schemas Organization/LocalBusiness de cada
// página crawleada — texto crudo, sin normalizar: dejamos que la propia IA juzgue
// consistencia (comparar direcciones a mano es frágil, "Av. Corrientes 1234" vs
// "Avenida Corrientes 1234, CABA" son el mismo lugar escrito distinto).
function extractNapSignals(pages) {
  const rows = []
  for (const p of pages) {
    if (p.error) continue
    for (const s of p.schemas ?? []) {
      if (!isOrgLikeSchema(s)) continue // subtipos incluidos, ver lib/schemaOrgTypes.js
      const addr = s.address
      rows.push({
        url:       p.url,
        name:      s.name ?? null,
        telephone: s.telephone ?? null,
        address:   typeof addr === 'string'
          ? addr
          : addr ? [addr.streetAddress, addr.addressLocality, addr.addressRegion, addr.postalCode].filter(Boolean).join(', ') : null,
      })
    }
  }
  return rows
}

// ─── Robots analysis — distingue bots de citación vs entrenamiento ────────────

function analyzeRobots(robotsTxt) {
  // IMPORTANTE: la distinción entre tipos cambia el impacto GEO:
  // - 'citation': bloquearlos REDUCE directamente las citas en IA (crítico)
  // - 'broad':    bloquearlos reduce visibilidad en AI Overviews (importante)
  // - 'training': bloquearlos es aceptable, no afecta citas directas
  const AI_CRAWLERS = [
    // Bots de CITACIÓN (bloquear = malo para GEO)
    { name: 'OAI-SearchBot',      type: 'citation', platform: 'ChatGPT' },
    { name: 'ClaudeBot',          type: 'citation', platform: 'Claude' },
    { name: 'Claude-SearchBot',   type: 'citation', platform: 'Claude' },
    { name: 'PerplexityBot',      type: 'citation', platform: 'Perplexity' },
    { name: 'Googlebot',          type: 'citation', platform: 'Google AI Overviews' },
    { name: 'Google-Extended',    type: 'citation', platform: 'Google AI Overviews' },
    { name: 'Applebot',           type: 'citation', platform: 'Apple Intelligence' },
    { name: 'Applebot-Extended',  type: 'citation', platform: 'Apple Intelligence' },
    { name: 'bingbot',            type: 'citation', platform: 'Bing Copilot' },
    { name: 'DuckAssistBot',      type: 'citation', platform: 'DuckDuckGo AI' },
    { name: 'YouBot',             type: 'citation', platform: 'You.com' },
    { name: 'Diffbot',            type: 'citation', platform: 'Diffbot / LLM feeds' },
    // Bots de ENTRENAMIENTO (bloquear = aceptable, no afecta citas directas)
    { name: 'GPTBot',             type: 'training', platform: 'OpenAI training' },
    { name: 'anthropic-ai',       type: 'training', platform: 'Anthropic training' },
    { name: 'cohere-ai',          type: 'training', platform: 'Cohere training' },
    { name: 'CCBot',              type: 'training', platform: 'Common Crawl' },
    { name: 'FacebookBot',        type: 'training', platform: 'Meta training' },
    { name: 'omgili',             type: 'training', platform: 'Omgili' },
    { name: 'Bytespider',         type: 'training', platform: 'TikTok/ByteDance' },
    { name: 'ImagesiftBot',       type: 'training', platform: 'Imagesift' },
    { name: 'ChatGPT-User',       type: 'training', platform: 'ChatGPT browsing' },
    // Bots de DESCUBRIMIENTO AMPLIO
    { name: 'ia_archiver',        type: 'broad', platform: 'Alexa/Wayback' },
    { name: 'Timpibot',           type: 'broad', platform: 'Timpi' },
  ]

  const lines = robotsTxt.toLowerCase().split('\n')

  function isCrawlerBlocked(name) {
    const nameL = name.toLowerCase()
    const userAgentIdx = lines.findIndex(l => l.trim() === `user-agent: ${nameL}`)
    const wildcardIdx  = lines.findIndex(l => l.trim() === 'user-agent: *')

    if (userAgentIdx !== -1) {
      // Collect all lines until the next user-agent block or end of file
      const block = []
      for (let i = userAgentIdx + 1; i < lines.length; i++) {
        if (lines[i].trim().startsWith('user-agent:')) break
        block.push(lines[i].trim())
      }
      return block.some(l => l === 'disallow: /')
    }
    if (wildcardIdx !== -1) {
      // Specific bot rule anywhere in file takes precedence over wildcard
      const hasExplicitRule = lines.some(l => l.trim() === `user-agent: ${nameL}`)
      if (hasExplicitRule) return false
      const block = []
      for (let i = wildcardIdx + 1; i < lines.length; i++) {
        if (lines[i].trim().startsWith('user-agent:')) break
        block.push(lines[i].trim())
      }
      return block.some(l => l === 'disallow: /')
    }
    return false
  }

  const result = { hasRobotsTxt: robotsTxt.length > 0, citation: [], training: [], broad: [] }

  for (const crawler of AI_CRAWLERS) {
    const blocked = isCrawlerBlocked(crawler.name)
    result[crawler.type].push({ ...crawler, blocked })
  }

  return result
}

// ─── Contexto de la corrida anterior — qué recomendaciones ya tienen tarea ───

const STATUS_LABELS = {
  COMPLETED:   '[RESUELTA]',
  IN_PROGRESS: '[EN CURSO]',
  PAUSED:      '[EN CURSO]',
  BLOCKED:     '[EN CURSO]',
  PENDING:     '[PENDIENTE — ya asignada a una tarea]',
}

async function buildPreviousRunContext(projectId, workspaceId, currentAuditId, pageData = null) {
  const prevAudit = await prisma.geoAudit.findFirst({
    where:   { projectId, workspaceId, status: 'completed', id: { not: currentAuditId } },
    orderBy: { createdAt: 'desc' },
    select:  { id: true, createdAt: true, findings: true, url: true },
  })
  if (!prevAudit) return ''

  // Las recomendaciones anteriores vuelven al prompt saneadas con las MISMAS reglas que
  // una respuesta nueva. Iban tal cual, con la invitación a repetir las pendientes: así la
  // auditoría #507 volvió a proponer Article en la home y un horario inventado, copiados
  // de la #477, que es anterior a esas reglas. Contra fuentes vacías, todo dato duro pasa
  // a placeholder — acá no hace falta el dato, solo saber qué se recomendó.
  const dropRule = auditDropRule(prevAudit.url)
  // null en lugar de sacarlo: el índice es el que vincula cada hallazgo con su tarea.
  const prevItems = JSON.parse(prevAudit.findings || '[]').map(item => (
    // Lo que el sitio de hoy desmiente no vuelve a entrar: la IA tiende a repetirlo.
    dropRule(item) || contradictionReason(item, pageData) ? null : guardAuditFacts({ items: [item] }, []).items[0]
  ))
  if (!prevItems.some(Boolean)) return ''

  const links = await prisma.geoFindingTask.findMany({
    where:   { auditId: prevAudit.id, kind: 'finding' },
    include: { task: { select: { status: true } } },
  })
  const statusByIndex = new Map(links.map(l => [l.itemIndex, l.task.status]))

  const lines = prevItems.map((item, idx) => {
    if (!item) return null // descartado: viola una regla vigente (los índices de tarea se conservan)
    const label = STATUS_LABELS[statusByIndex.get(idx)] ?? '[PENDIENTE — sin tarea creada]'
    return `${label} ${item.title}${item.action ? ` — Acción sugerida entonces: ${item.action}` : ''}`
  }).filter(Boolean).join('\n')

  const dateStr = prevAudit.createdAt.toISOString().slice(0, 10)

  return `

═══════════════════════════════════════════════════════════
CONTEXTO: RECOMENDACIONES DEL ANÁLISIS ANTERIOR (${dateStr})
Estas son las recomendaciones de la corrida previa de este mismo sitio, con su estado
actual según el seguimiento de tareas del equipo (RESUELTA = la tarea se completó,
EN CURSO = hay una tarea en progreso/pausada/bloqueada, PENDIENTE = sin avance real):

${lines}

REGLAS para usar este contexto:
- Los DATOS DEL SITIO de esta corrida mandan: si dicen que una señal (fechas, autoría,
  responsable, reseñas en texto, un schema) está presente, el hallazgo anterior que la daba
  por ausente quedó desmentido. No lo repitas ni en items ni en negativeSignals.
- Las reglas de este prompt mandan sobre estas recomendaciones: algunas son de antes de
  esas reglas. Nunca copies de acá un dato duro (horario, tiempo, precio, cantidad), un
  schema que no corresponde a esta página ni una fuente externa.
- Si un hallazgo marcado [RESUELTA] o [EN CURSO] sigue sin corregirse en el HTML actual,
  NO lo repitas como item nuevo igual a como estaba: reportalo como regresión o seguimiento
  dentro de su descripción, dejando explícito que ya hay (o hubo) una tarea asociada.
- Si un hallazgo marcado [RESUELTA] o [EN CURSO] efectivamente ya no está presente en el
  sitio, no lo incluyas en "items" de esta corrida.
- Los marcados [PENDIENTE — sin tarea creada] podés repetirlos como item nuevo si siguen
  vigentes (nadie tomó acción todavía).
- Los marcados [PENDIENTE — ya asignada a una tarea] no los repitas como item nuevo salvo
  que el problema haya empeorado significativamente.
═══════════════════════════════════════════════════════════`
}

// ─── Claude analysis ──────────────────────────────────────────────────────────

const SYSTEM_PROMPT = `Eres un experto en GEO (Generative Engine Optimization) — la práctica de optimizar sitios web para aparecer en respuestas de motores de búsqueda con IA como ChatGPT, Perplexity, Claude, Google AI Overviews y Bing Copilot.

Analizás el contenido de una página web y devolvés un análisis estructurado en JSON.

IMPORTANTE: Responde ÚNICAMENTE con JSON válido, sin texto adicional, sin markdown, sin bloques de código. Solo el objeto JSON. El JSON debe ser estrictamente válido: sin comas colgantes antes de "}" o "]", con las comillas internas de los strings escapadas (\\"), y sin saltos de línea literales dentro de un string (usá \\n si hace falta).`

// ¿Es la home (la raíz del sitio o de un idioma: /, /en/, /pt-br/)? Importa para qué
// schemas tiene sentido proponer: Article es de las notas del blog, y en la home de un
// negocio es un error (auditoría #477: proponía Article y <article> en la home comercial).
function isHomePage(url) {
  try {
    const path = new URL(url).pathname.replace(/\/+$/, '')
    return path === '' || /^\/[a-z]{2}(?:-[a-z]{2})?$/i.test(path)
  } catch { return false }
}

const IMPORTANT_SCHEMA_TYPES = ['Organization', 'WebSite', 'Article', 'FAQPage', 'BreadcrumbList', 'LocalBusiness', 'Product']
const HOME_EXCLUDED_SCHEMA_TYPES = ['Article', 'BreadcrumbList']

// Los tipos que vale la pena señalar como ausentes en ESTA página, según su tipo.
function importantSchemaTypesFor(url, list = IMPORTANT_SCHEMA_TYPES) {
  return isHomePage(url) ? list.filter(t => !HOME_EXCLUDED_SCHEMA_TYPES.includes(t)) : list
}

// Hallazgos que se descartan enteros, por código: lo que el prompt prohíbe y la IA igual
// propuso (auditoría #507: "Article schema y bylines ausentes en home" y BreadcrumbList en
// la home, aunque el prompt ya decía que no). Mira título y acción, que es lo que alguien
// ejecuta; una descripción que solo menciona el tipo no alcanza para descartar.
const HOME_ONLY_SCHEMA_RE = /\b(?:Article|BlogPosting|NewsArticle|BreadcrumbList)\b|<article>/i
const REVIEW_SCHEMA_RE    = /\b(?:AggregateRating|reviewCount)\b|\bReview\s+schema\b|schema(?:\.org)?\s+(?:de\s+)?Review\b/i

// El rastreo solo comprueba que el sitemap exista: no lee sus prioridades, así que todo lo
// que se diga de ellas es inventado. Además Google ignora <priority> y <changefreq>.
const SITEMAP_PRIORITY_RE = /sitemap[^.;]{0,60}\b(?:priorid|priority|changefreq|frecuencia)|\b(?:priorid\w*|priority|changefreq|frecuencia)[^.;]{0,60}sitemap/i

function auditDropRule(url) {
  const home = isHomePage(url)
  return item => {
    const text = `${item?.title ?? ''} ${item?.action ?? ''}`
    if (REVIEW_SCHEMA_RE.test(text)) return 'propone markup de reseñas (AggregateRating/Review), que la herramienta no recomienda'
    if (SITEMAP_PRIORITY_RE.test(item?.title ?? '')) return 'opina sobre prioridades del sitemap, que el rastreo no lee y Google ignora'
    if (home && HOME_ONLY_SCHEMA_RE.test(text)) return 'propone Article/BreadcrumbList en la home'
    return null
  }
}

/**
 * Pasa la respuesta de la IA por geoFactGuard: horarios, tiempos, precios y cantidades
 * que no figuran en el sitio (con su footer) ni en los datos del negocio se reemplazan
 * por un placeholder. Lo usan el diagnóstico propio y el de un competidor.
 */
// Todo lo que el equipo lee del diagnóstico, con los placeholders en castellano.
function humanizeFindings(list = []) {
  return list.map(o => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k, humanizePlaceholders(v)])))
}

function guardAiFacts(result, site, { project = null, briefs = [] } = {}) {
  const { url, pageData, extraPages = [], napRows = [] } = site
  const sources = [
    pageData.fullText, pageData.title, pageData.description,
    ...extraPages.flatMap(p => [p.fullText, p.title, p.description]),
    formatBusinessFactsBlock(buildBusinessFacts({ project: project || {}, briefs, napRows })),
  ]
  const dropRule = auditDropRule(url)
  const contradicts = o => {
    const reason = contradictionReason(o, pageData)
    return reason && `contradice lo leído en el sitio: ${reason}`
  }
  const guarded = guardAuditFacts(result, sources, {
    dropItem:   item => dropRule(item) ?? contradicts(item),
    dropSignal: contradicts,
  })
  guarded.items           = humanizeFindings(guarded.items)
  guarded.negativeSignals = humanizeFindings(guarded.negativeSignals)
  if (guarded.replaced.length) {
    console.log(`[GeoAudit] ${guarded.replaced.length} dato(s) sin fuente reemplazado(s) por placeholder: ${guarded.replaced.map(r => `"${r.original}"`).join(', ')}`)
  }
  if (guarded.dropped.length) {
    console.log(`[GeoAudit] ${guarded.dropped.length} hallazgo(s) descartado(s): ${guarded.dropped.map(d => `"${d.title}" (${d.reason})`).join(', ')}`)
  }
  return guarded
}

// Autoría, responsable, fechas y reseñas en texto, dichas como hechos: la IA recibe el
// contenido recortado (MAIN_TEXT_CHARS) y sin el footer, así que si no se le dice que algo
// está, concluye que falta.
function formatPeopleAndDates(pageData, extraPages = []) {
  const pages  = [pageData, ...extraPages.filter(p => !p.error)]
  const person = pages.map(p => p.responsiblePerson).find(Boolean)
  const { schemaPublished, schemaModified, html } = pageData.dateSources ?? {}

  const author = pageData.visibleAuthor
    ? `detectada, con firma VISIBLE en esta página: "${pageData.visibleAuthor}". Vale para toda la página: no hace falta una firma debajo de cada sección, y no digas que falta autoría o byline`
    : pages.some(p => p.hasAuthor)
    ? 'detectada (author en el JSON-LD, o byline en otra página rastreada). No la reportes como ausente; lo único que podés señalar es que en esta página no se encontró una firma visible'
    : 'NO detectada en ninguna de las páginas rastreadas — ausencia de autoría reduce score E-E-A-T'
  const responsible = person
    ? `${person.name}${person.jobTitle ? `, ${person.jobTitle}` : ' (sin cargo declarado)'}${person.hasProfile ? ', con perfil externo enlazado (sameAs)' : ', sin perfil externo enlazado'} — schema Person vinculado al negocio. Prueba quién está detrás de la empresa, no quién escribió el contenido: es una señal aparte de AUTORÍA`
    : 'no hay un schema Person vinculado al negocio en las páginas rastreadas'
  const dates = pageData.hasDates
    ? `detectadas. La más reciente es "${pageData.latestDate}": calculá la antigüedad contra la fecha de hoy; si tiene más de 12-18 meses, es una señal de contenido desactualizado aunque "tenga fecha"
  • datePublished en el JSON-LD de la página: ${schemaPublished ?? 'ausente'}
  • dateModified en el JSON-LD de la página: ${schemaModified ?? 'ausente'}
  • fecha VISIBLE en la página, incluido el pie (<time> o itemprop): ${html ? `${html}. No digas que falta una fecha visible ni que está solo en el schema` : 'ausente'}
  Solo podés decir que falta una fecha si acá figura "ausente"`
    : 'NO detectadas — sin fechas los LLMs no pueden validar frescura del contenido'
  const reviews = pageData.staticReviews
    ? `${pageData.staticReviews} bloque(s) de reseñas o testimonios escritos en el HTML, legibles sin JavaScript. NO digas que las reseñas no son rastreables ni que están solo en un widget o iframe`
    : `no se detectaron en el HTML${pageData.orgFields?.aggregateRating ? '. El JSON-LD declara un AggregateRating, pero un promedio no reemplaza a reseñas que se puedan leer' : ''}`

  return `AUTORÍA: ${author}
RESPONSABLE DEL NEGOCIO: ${responsible}
FECHA DE HOY (para evaluar frescura real, no solo presencia/ausencia): ${new Date().toISOString().slice(0, 10)}
FECHAS DE LA PÁGINA: ${dates}
RESEÑAS EN TEXTO: ${reviews}`
}

function buildPrompt(url, pageData, robotsData, llmsData, aiDiscovery, previousRunContext = '', project = null, extraPages = [], napRows = [], briefs = []) {
  const blockedCitation = robotsData.citation.filter(c => c.blocked)
  const blockedTraining = robotsData.training.filter(c => c.blocked)
  const allowedCitation = robotsData.citation.filter(c => !c.blocked)

  // Un schema puede estar perfecto y vivir en otra página: Article en las notas,
  // BreadcrumbList y FAQPage en las internas. Decir "falta Article" mirando solo el home
  // es un dato falso, y era una de las quejas reportadas ("dice que falta schema que sí
  // está"). Lo que se rastreó aparte va explícito, con la aclaración de qué se puede
  // concluir de ahí y qué no (3 páginas no son el sitio entero).
  // Datos duros del negocio (brief de Marca + brief de SEO/SEM + el NAP del JSON-LD en
  // vivo) y la regla de que lo que no esté ahí no se inventa — ver lib/businessFacts.js.
  // Antes el prompt no recibía NI UN dato del negocio: de ahí las reseñas y los horarios
  // inventados que se reportaron.
  const businessFacts = formatBusinessFactsBlock(buildBusinessFacts({ project: project || {}, briefs, napRows }))

  // Redes y fuentes oficiales van en su propia lista: mezcladas en una muestra de 10 podían
  // quedar afuera, y la IA las daba por ausentes (#513).
  const listedApart = new Set([...pageData.socialLinks, ...pageData.authorityLinks])
  const otherLinks = pageData.externalLinks.filter(u => !listedApart.has(u))

  const otherPagesTypes = [...new Set(extraPages.flatMap(p => p.schemaTypes ?? []))]
    .filter(t => !(pageData.schemaTypes ?? []).includes(t))
  const otherPagesSchemaNote = extraPages.length === 0
    ? 'Solo se rastreó esta página: hablá de los tipos ausentes EN ESTA PÁGINA, nunca "el sitio no tiene" un schema que podría estar en otra.'
    : otherPagesTypes.length
      ? `Tipos presentes en OTRAS páginas rastreadas (y por lo tanto NO ausentes del sitio, no los reportes como faltantes): ${otherPagesTypes.join(', ')}. Si un tipo falta en el home pero está en otra página, el hallazgo — si corresponde — es "falta en el home", no "el sitio no lo tiene".`
      : `En las otras ${extraPages.length} página(s) rastreada(s) no apareció ningún tipo adicional. Igual son ${extraPages.length + 1} página(s) de todo el sitio: un tipo que suele vivir en las notas del blog o en las internas (Article, BreadcrumbList, FAQPage) puede estar sin que se haya visto acá, así que no afirmes que el sitio no lo tiene.`

  return `Analizá el siguiente sitio web para GEO y devolvé un JSON con este formato exacto:

{
  "components": {
    "citability": <0-100>,
    "brandAuthority": <0-100>,
    "eeat": <0-100>,
    "technical": <0-100>,
    "schema": <0-100>,
    "platforms": <0-100>
  },
  "items": [
    {
      "severity": "high" | "medium" | "low",
      "component": "citability" | "brandAuthority" | "eeat" | "technical" | "schema" | "platforms",
      "title": "<título corto del problema>",
      "description": "<qué está mal y por qué importa para GEO>",
      "action": "<acción concreta a tomar para resolverlo>",
      "impact": "<impacto esperado en visibilidad IA, en términos cualitativos (alto/medio/bajo + por qué) — no inventes porcentajes específicos, son señales probabilísticas, no mediciones garantizadas>"
    }
  ],
  "negativeSignals": [
    {
      "title": "<señal negativa detectada>",
      "description": "<por qué reduce la citabilidad en IA>"
    }
  ]
}

═══════════════════════════════════════════════════════════
METODOLOGÍA GEO (v2, actualizada 2026) — basada en investigación académica (Princeton KDD
2024) + evidencia de comportamiento real de crawlers/motores de IA relevada en 2026.
Las siguientes técnicas tienen asociación medida con mayor visibilidad en IA — son SEÑALES
CON EVIDENCIA, no garantías: un sitio puede aplicarlas todas y aun así no ser citado (depende
también de la competencia, la pregunta exacta del usuario, y señales externas al sitio que
este análisis no puede medir). Comunicá los items como oportunidades de mejora probables, no
como promesas de resultado.
• Citar fuentes externas de autoridad con enlaces: asociado a mayor visibilidad
• Estadísticas con fechas recientes (últimos 1-2 años): asociado a mayor visibilidad
• Citas de expertos con atribución clara: asociado a mayor visibilidad
• Estructura respuesta-primero (conclusión en las primeras 150 palabras): asociado a mayor visibilidad
• Párrafos autónomos de 50-150 palabras con datos concretos: asociado a mayor visibilidad
• Secciones FAQ con respuestas directas: asociado a mayor visibilidad
• Lenguaje fluido y natural (vs keyword stuffing): asociado a mayor visibilidad
• IMPORTANTE (hallazgo 2026): la mayoría de las citas de IA en la práctica vienen de fuentes
  DE TERCEROS (prensa, reviews, directorios), no del sitio propio — por eso señales externas
  como el Domain Rating (ver más abajo si está disponible) pesan en brandAuthority tanto o más
  que el contenido on-page de esta sola página.
• IMPORTANTE (hallazgo 2026): llms.txt y endpoints no-estándar (/.well-known/ai.txt,
  /ai/summary.json) tienen evidencia de que los crawlers de IA reales casi nunca los leen — no
  los trates como palancas de alto impacto.

RÚBRICA DE PUNTAJE (cada componente suma hasta 100). Para cada criterio otorgá SOLO el
total, la mitad o 0 — nunca un valor intermedio —, según los DATOS DEL SITIO de abajo, y
devolvé la suma. No ajustes el resultado por impresión general ni por la corrida anterior:
los mismos datos tienen que dar siempre el mismo puntaje.
• citability: respuesta directa en las primeras 150 palabras (20) · párrafos autónomos con
  datos concretos (25) · FAQ (15) · enlaces a fuentes de autoridad (15) · cifras y datos (10)
  · fecha de la página: total si tiene menos de 12 meses, mitad si es más vieja, 0 si no hay (15)
• brandAuthority: Domain Rating, única excepción a total/mitad/0: 0-9 = 5, 10-29 = 15,
  30-49 = 25, 50 o más = 40, no disponible = 20 (40) · entidad del negocio con sameAs (20)
  · nombre, dirección y teléfono consistentes (15) · reseñas legibles en texto (15)
  · trayectoria comprobable en la página (10)
• eeat: autoría del contenido (25) · responsable identificado con cargo o perfil (15) · datos
  de contacto (15) · experiencia demostrada con hechos concretos (15) · afirmaciones con
  fuente (15) · fecha de la página, mismo criterio que en citability (15)
• technical: indexable (25) · contenido legible sin JavaScript (20) · bots de citación
  permitidos (25) · sitemap (10) · título y meta descripción (10) · canonical e idioma (10)
• schema: Organization/LocalBusiness o subtipo (35) · campos de ese schema completos (25)
  · WebSite o WebPage (15) · FAQPage u otro tipo propio del contenido (15) · datos sin
  contradicciones entre páginas (10)
• platforms: bots de cada plataforma permitidos (35) · Open Graph y Twitter Card (20)
  · jerarquía clara de H1/H2/H3 (20) · respuestas extraíbles (15) · RSS (10)
═══════════════════════════════════════════════════════════

⚠ IMPORTANTE — LIMITACIÓN DEL ANÁLISIS ESTÁTICO:
Este análisis se basa en el HTML estático de la página (sin ejecutar JavaScript). Por eso:
- Widgets de terceros (Google Reviews, Elfsight, Trustpilot, chats, mapas) aparecen como contenedores vacíos aunque funcionen perfectamente en el browser.
- Si detectás que una sección tiene un heading pero el contenido parece ausente, verificá si puede tratarse de un widget dinámico antes de marcarlo como señal negativa.
- NO reportes como "sección vacía" o "contenido faltante" lo que puede ser contenido dinámico. En su lugar, si corresponde, recomendá añadir markup estático Schema.org que sí sea rastreable por IA.

DATOS DEL SITIO:
URL: ${url}
${pageData.isNoindex ? '⛔ NOINDEX DETECTADO: la página tiene meta robots noindex — ningún motor de búsqueda ni IA puede indexarla ni citarla. Este es el hallazgo más crítico posible.' : ''}
${pageData.likelySPA ? '⚠ POSIBLE SPA/CSR: el HTML inicial tiene muy poco contenido (<150 palabras, sin H1, sin schemas). El sitio podría renderizarse con JavaScript en el cliente, lo que impide que los crawlers de IA lean el contenido real.' : ''}
${pageData.hasDynamicReviewWidget && !pageData.staticReviews ? `⚠ WIDGETS DINÁMICOS DE RESEÑAS DETECTADOS: ${pageData.dynamicWidgets.join(', ')}. Estas reseñas son invisibles para crawlers de IA (y para este análisis estático). Aunque el sitio SÍ tiene reseñas, no son rastreables. NO lo reportes como "ausencia de testimonios"; la recomendación correcta es mostrar algunas reseñas reales como texto en el HTML (citadas, con nombre y fecha) y enlazar al perfil público donde viven. NO recomiendes AggregateRating ni Review (ver regla de reseñas abajo).` : ''}

═══ AUTORIDAD EXTERNA (fuente de terceros, no el HTML de esta página) ═══
${project?.domainRating != null
  ? `Domain Rating (Ahrefs, fuerza del perfil de backlinks del dominio): ${Math.round(project.domainRating)}/100. Usalo como señal de ENTRADA para el componente brandAuthority (no es on-page): un DR alto es evidencia real de autoridad externa aunque el HTML de esta página no la muestre; un DR bajo o ausente no es automáticamente un hallazgo negativo, pero sí limita cuánto puede subir brandAuthority solo con señales on-page.`
  : 'Domain Rating (Ahrefs) no disponible para este proyecto — no penalices brandAuthority por esta ausencia, simplemente basate en las señales on-page de esta página para ese componente.'}

TÍTULO: ${pageData.title || '(sin título)'}
META DESCRIPCIÓN: ${pageData.description || '(sin meta descripción)'}
CANONICAL (<link rel="canonical"> en el <head> del HTML): ${pageData.canonical || '(no definido)'}
IDIOMA (lang attr): ${pageData.langAttr || '(no definido)'}
HREFLANG (versiones de idioma declaradas en el <head>): ${pageData.hreflang.length ? `presente — ${pageData.hreflang.slice(0, 15).map(h => `${h.lang}: ${h.href}`).join(' | ')}. No digas que falta` : 'no hay. Solo es un problema si el sitio tiene versiones en otros idiomas'}
PALABRAS EN PÁGINA: ${pageData.wordCount}
ESTADÍSTICAS/DATOS detectados: ${pageData.statsMatches} ocurrencias
SECCIÓN FAQ: ${pageData.hasFaq ? 'presente' : 'no detectada'}${pageData.faqSchema ? ` — FAQPage en el JSON-LD de ESTA página: ${pageData.faqSchema.questions} pregunta(s), ${pageData.faqSchema.answered} con respuesta (acceptedAnswer), ${pageData.faqSchema.visible} también en el texto de la página` : ''}
RSS/ATOM FEED: ${pageData.rssLink ? `presente (${pageData.rssLink})` : 'no detectado'}

${formatPeopleAndDates(pageData, extraPages)}

H1: ${pageData.h1.join(' | ') || '(sin H1)'}
H2: ${pageData.h2.join(' | ') || '(ninguno)'}
H3: ${pageData.h3.join(' | ') || '(ninguno)'}

OPEN GRAPH: título="${pageData.og.title}", descripción="${pageData.og.description}", imagen="${pageData.og.image ? 'presente' : 'ausente'}"
TWITTER CARD: ${pageData.twitterCard || 'no configurado'}

CONTENIDO PRINCIPAL${pageData.contentTruncated ? ' (RECORTADO: la página sigue. No afirmes que falta algo que podría estar más abajo)' : ' (completo)'}:
${pageData.bodyText}

PIE DE PÁGINA (donde el sitio suele publicar horarios, dirección y contacto):
${pageData.footerText || '(la página no tiene <footer> o está vacío)'}

SCHEMAS JSON-LD: ${pageData.schemas.length} detectados
Tipos presentes: ${pageData.schemaTypes.join(', ') || 'ninguno'}
Tipos GEO importantes ausentes EN ESTA PÁGINA: ${missingSchemaTypes(pageData.schemaTypes, importantSchemaTypesFor(url, ['Organization','WebSite','Article','FAQPage','BreadcrumbList'])).join(', ') || 'ninguno'}
${isHomePage(url) ? 'TIPO DE PÁGINA: es la HOME del sitio (página comercial del negocio). NO propongas Article, BlogPosting, NewsArticle ni BreadcrumbList, ni envolver su contenido en <article>: los primeros son para las notas del blog y BreadcrumbList para páginas internas — la home es la raíz, no tiene migas de pan. Un hallazgo que los proponga en la home se descarta automáticamente.' : ''}
${otherPagesSchemaNote}
${pageData.orgFields
  ? `Campos del schema Organization/LocalBusiness detectado (SOLO podés decir que un campo falta si acá dice "ausente" — no inventes otros campos faltantes, no tenés visibilidad de ningún otro):
${Object.entries(pageData.orgFields).map(([k, v]) => `  • ${k}: ${v ? 'presente' : 'ausente'}`).join('\n')}`
  : 'No se detectó ningún schema Organization/LocalBusiness — no afirmes nada sobre qué campos tiene o le faltan, solo que el tipo en sí está ausente.'}

═══ ACCESO DE CRAWLERS IA ═══
ROBOTS.TXT: ${robotsData.hasRobotsTxt ? 'presente' : 'NO encontrado (todos los bots permitidos por defecto)'}

⚠ BOTS DE CITACIÓN bloqueados (CRÍTICO — reducen citas directas en IA):
${blockedCitation.length ? blockedCitation.map(c => `  • ${c.name} (${c.platform})`).join('\n') : '  Ninguno bloqueado ✓'}

✓ BOTS DE CITACIÓN permitidos:
${allowedCitation.length ? allowedCitation.map(c => `  • ${c.name} (${c.platform})`).join('\n') : '  Ninguno permitido'}

BOTS DE ENTRENAMIENTO bloqueados (aceptable — no afecta citas directas):
${blockedTraining.length ? blockedTraining.map(c => `  • ${c.name}`).join('\n') : '  Ninguno bloqueado'}

═══ LLMS.TXT ═══
${llmsData.exists
  ? `PRESENTE ✓\nContenido:\n${llmsData.content}`
  : 'AUSENTE — llms.txt es un estándar PROPUESTO (llmstxt.org), pero evidencia de 2026 confirma que los crawlers de IA reales (GPTBot, ClaudeBot, PerplexityBot, OAI-SearchBot) casi nunca lo leen: en una medición de 500M+ visitas de bots de IA, solo 408 pidieron ese archivo. NO lo reportes como hallazgo de alta prioridad ni como algo que mueva mucho el componente platforms — a lo sumo, si platforms queda con pocos hallazgos, mencionalo como mejora menor y de bajo esfuerzo (no "crítico" ni "alto impacto").'}

═══ DESCUBRIMIENTO/CRAWL (sitemap) ═══
/sitemap.xml: ${aiDiscovery.sitemap?.exists ? 'presente ✓ (solo se comprobó que existe: no opines sobre sus prioridades, frecuencias ni qué URLs lista)' : 'ausente — afecta descubrimiento normal de páginas, es relevante para technical, no es una señal GEO específica de IA'}

LINKS INTERNOS: ${pageData.internalLinks.length}
ENLACES A FUENTES OFICIALES (gobierno, universidades) en esta página: ${pageData.authorityLinks.length || 'ninguno'}
${pageData.authorityLinks.slice(0, 10).map(u => `  • ${u}`).join('\n')}${pageData.authorityLinks.length ? '\nLa página SÍ cita fuentes oficiales: no digas que faltan enlaces a organismos o autoridades.' : ''}
ENLACES A REDES SOCIALES en esta página (visibles, incluido el pie): ${pageData.socialLinks.length ? `${pageData.socialLinks.slice(0, 10).join(' | ')}. No digas que faltan` : 'ninguno'}
LINKS EXTERNOS (citas), sin contar redes ni fuentes oficiales — ${otherLinks.length} en total, muestra de hasta 10:
${otherLinks.length ? otherLinks.slice(0, 10).map(u => `  • ${u}`).join('\n') : '  (ninguno)'}
No te limites a contar estos links: evaluá si citan FUENTES DE AUTORIDAD (medios reconocidos, instituciones, papers, sitios de gobierno o universidades de cualquier país (.gov, .gob.ar, .gub.uy, .edu), players grandes y reconocidos del rubro) — eso es lo que la investigación confirma que aumenta citabilidad, no la cantidad cruda de links salientes. Enlazar solo a redes sociales propias, proveedores de plantillas/temas, o sitios de bajo valor no cuenta como "citar fuentes".

${extraPages.length ? `═══ OTRAS PÁGINAS DEL SITIO (además del home de arriba) ═══
Se rastrearon ${extraPages.length} página(s) más, priorizando las que suelen tener datos de contacto/empresa:
${extraPages.map(p => p.error
  ? `  • ${p.url} — no se pudo cargar (HTTP ${p.status || '?'})`
  : `  • ${p.url} — título: "${p.title || '(sin título)'}" | ${p.wordCount} palabras | schemas: ${p.schemaTypes.join(', ') || 'ninguno'}${p.isNoindex ? ' | ⛔ NOINDEX' : ''}`
).join('\n')}

CONSISTENCIA DE ENTIDAD: el NAP (nombre/dirección/teléfono) leído del JSON-LD de cada página está en el bloque DATOS DEL NEGOCIO de más abajo. Si hay más de una fila y los datos difieren entre páginas (nombre, teléfono o dirección distintos, más allá de formato), reportalo como hallazgo de inconsistencia de entidad (afecta eeat/brandAuthority) — pero si son el mismo dato escrito distinto (ej. "Av. Corrientes 1234" vs "Avenida Corrientes 1234, CABA"), NO lo reportes como inconsistencia.
` : ''}
${businessFacts}
${previousRunContext}

═══ INSTRUCCIONES PARA EL ANÁLISIS ═══
Incluí entre 5 y 10 items priorizados por impacto GEO real, ordenados de mayor a menor severidad.
Cada item debe combinar el problema con la acción concreta y el impacto esperado, en términos cualitativos — son señales con evidencia de asociación, no garantías de resultado, así que no inventes porcentajes exactos de mejora.
Cada item de "items" debe tratar UN solo problema de UN solo componente — nunca combines en un mismo item dos causas sin relación directa entre sí (ej. Domain Rating bajo es una señal externa de brandAuthority, y un schema ausente es una señal propia de schema; aunque ambos componentes den bajo, son hallazgos independientes con acciones independientes, así que van en items separados, no fusionados en un solo título/acción).
NUNCA afirmes que un campo específico de un schema (logoUrl, email, sameAs, foundingDate, telephone, address, etc.) está ausente salvo que la sección "Campos del schema Organization/LocalBusiness" de arriba lo diga explícitamente — no tenés visibilidad real del JSON-LD campo por campo más allá de eso, así que inventar qué "falta" ahí es un dato falso, no una inferencia razonable. Si no hay esa sección, limitate a hablar del TIPO de schema (presente/ausente), nunca de sus propiedades internas.
En negativeSignals, detectá señales que REDUCEN citabilidad: lenguaje excesivamente autopromocional, contenido escaso (<300 palabras), keyword stuffing, texto oculto, ausencia de autoría, fechas desactualizadas.
NUNCA reportes como señal negativa contenido que podría ser un widget dinámico (reseñas, mapas, chat). Si hay widgets de reseñas dinámicos detectados, reportalos como oportunidad de mejora GEO (mostrar reseñas reales como texto rastreable y enlazar al perfil donde viven), no como "sección vacía" o "ausencia de testimonios".
REGLA DE RESEÑAS: NUNCA recomiendes agregar AggregateRating, Review ni reviewCount. Google no muestra estrellas para reseñas que un negocio publica sobre sí mismo (LocalBusiness/Organization), y markup de reseñas que no se corresponde con datos visibles y verificables expone al sitio a una acción manual. El generador de Schema.org de esta herramienta tampoco los arma. Si el sitio ya tiene ese markup, no lo cuestiones ni lo amplíes.
DATOS DE LA PÁGINA: además del bloque DATOS DEL NEGOCIO, vale lo que la página publica textualmente (contenido principal y pie de página de arriba): podés citarlo tal cual, sin redondearlo ni completarlo. Un horario, un tiempo de entrega, un precio o una cantidad que no esté en ninguno de los dos va como placeholder ({{HORARIO}}, {{TIEMPO}}, {{PRECIO}}, {{CANTIDAD}}). Los placeholders van SOLO en "action", dentro del texto que el equipo tiene que completar: en title, description e impact redactá la frase sin el dato. Nunca pongas un placeholder para un dato que la página ya publica.
SERVICIOS, POLÍTICAS Y REQUISITOS: no propongas contenido que afirme servicios, coberturas, seguros, requisitos (edad mínima, licencias, documentos), políticas o canales de atención que no figuren en la página o en DATOS DEL NEGOCIO (ej.: "asistencia 24/7", "responsabilidad civil ilimitada", "mapas impresos", "edad mínima de 21 para camionetas"). Si recomendás una sección nueva (requisitos, coberturas, preguntas frecuentes), describí QUÉ debería responder y dejá cada dato como placeholder para que lo complete el equipo. Tampoco uses nombres de seguros, trámites u organismos de otro país (ej. SOAT): el negocio opera en el país de su dirección.
FUENTES EXTERNAS: no nombres organismos, instituciones, medios ni sitios externos concretos (ni sus siglas) como fuente a citar o enlazar, salvo que ya aparezcan en los links externos o en el contenido de la página. Elegir la fuente oficial correcta requiere verificarla, y una equivocada daña la credibilidad que se busca ganar: si corresponde citar una fuente, escribí {{FUENTE_OFICIAL}} y describí qué tipo de fuente hace falta (ej. "el organismo que emite el permiso").
Si no detectás señales negativas, devolvé negativeSignals: [].`
}

// ─── Parseo tolerante de la respuesta de la IA ────────────────────────────────
// Los LLM a veces devuelven JSON casi válido con errores típicos (coma colgante
// antes de "}"/"]"). Antes de rendirse, se intenta sanear eso antes de parsear.

const parseAuditResult = parseLooseJson

// ─── Main analysis function ───────────────────────────────────────────────────

async function setStep(auditId, step) {
  await prisma.geoAudit.update({
    where: { id: auditId },
    data:  { errorMsg: step },
  }).catch(err => console.error('[GeoAudit] Error al actualizar paso:', err.message))
}

// Todo lo que se lee del sitio, sin IA: home + robots.txt + llms.txt + sitemap + hasta
// `maxExtraPages` páginas más (priorizando las de NAP). Lo comparten el diagnóstico del
// proyecto y el de un competidor (geoCompetitor.service.js): el mismo motor sobre
// cualquier URL, así los dos lados de la comparación se miden igual.
async function collectSiteData(url, { maxExtraPages = 3, onStep = async () => {}, logTag = '' } = {}) {
  await assertPublicUrl(url)
  const origin = new URL(url).origin
  const [html, robotsTxt, llmsData, aiDiscovery] = await Promise.all([
    fetchPage(url),
    fetchRobotsTxt(origin),
    fetchLlmsTxt(origin),
    fetchAiDiscovery(origin),
  ])

  await onStep('Extrayendo contenido y estructura…')
  const pageData   = extractPageData(html, url)
  const robotsData = analyzeRobots(robotsTxt)

  // Crawlear páginas extra (#4/#9) — home + hasta `maxExtraPages` priorizando
  // patrones de NAP (Contacto/Nosotros). Best-effort: un fallo acá no debe tirar
  // abajo todo el audit, el análisis sigue con solo el home si hace falta.
  let extraPages = []
  if (maxExtraPages > 0) {
    await onStep('Rastreando otras páginas del sitio…')
    try {
      const seeds = pickExtraSeeds(pageData.internalLinks, url, origin, maxExtraPages)
      // Si queda lugar, sumar 1 post de blog real por sitemap (ver
      // fetchRecentBlogPostUrl) — las páginas NAP siguen teniendo prioridad,
      // esto solo ocupa un slot que de otra forma quedaría vacío o con una
      // página "rest" menos relevante.
      if (seeds.length < maxExtraPages) {
        const blogPost = await fetchRecentBlogPostUrl(origin)
        if (blogPost && blogPost !== url && !seeds.includes(blogPost)) seeds.push(blogPost)
      }
      if (seeds.length) {
        const crawled = await crawlSite({
          seedUrl:    seeds[0],
          extraSeeds: seeds.slice(1),
          maxPages:   seeds.length,
          extract:    extractPageData,
        })
        extraPages = crawled.filter(p => p.url !== url) // por si el home se coló entre los links
      }
    } catch (err) {
      console.error(`[GeoAudit] Crawl multi-página falló${logTag ? ` (${logTag})` : ''}, se sigue solo con el home:`, err.message)
    }
  }
  const napRows = extractNapSignals([{ ...pageData, url }, ...extraPages])
  return { url, pageData, robotsData, llmsData, aiDiscovery, extraPages, napRows }
}

// Las señales on-page medibles sin IA, en una forma plana y comparable entre dos
// sitios (ver lib/geoCompare.js). Se guardan también en el rawData del diagnóstico
// propio, aunque hoy lo que se compara es una lectura fresca de los dos sitios.
function computeGeoSignals(site) {
  const { pageData, robotsData, llmsData, aiDiscovery, extraPages = [], napRows = [] } = site
  const okPages = extraPages.filter(p => !p.error)
  const all = [pageData, ...okPages]
  return {
    pagesCrawled:        1 + okPages.length,
    wordCount:           pageData.wordCount ?? 0,
    isNoindex:           !!pageData.isNoindex,
    likelySPA:           !!pageData.likelySPA,
    hasFaq:              all.some(p => p.hasFaq),
    hasAuthor:           all.some(p => p.hasAuthor),
    hasResponsiblePerson: all.some(p => p.responsiblePerson),
    hasDates:            all.some(p => p.hasDates),
    hasVisibleAuthor:    !!pageData.visibleAuthor,
    hasVisibleDate:      !!pageData.dateSources?.html,
    authorityLinks:      (pageData.authorityLinks ?? []).length,
    socialLinks:         (pageData.socialLinks ?? []).length,
    hreflang:            (pageData.hreflang ?? []).map(h => h.lang),
    faqSchema:           pageData.faqSchema ?? null,
    staticReviews:       pageData.staticReviews ?? 0,
    statsMatches:        pageData.statsMatches ?? 0,
    externalLinks:       (pageData.externalLinks ?? []).length,
    hasRss:              !!pageData.rssLink,
    hasOgImage:          !!pageData.og?.image,
    hasOrgSchema:        all.some(p => p.orgFields != null),
    hasNapInSchema:      napRows.some(r => r.name || r.telephone || r.address),
    schemaTypes:         [...new Set(all.flatMap(p => p.schemaTypes ?? []))].sort(),
    hasRobotsTxt:        !!robotsData.hasRobotsTxt,
    blockedCitationBots: robotsData.citation.filter(c => c.blocked).map(c => c.name),
    llmsTxt:             !!llmsData.exists,
    sitemap:             !!aiDiscovery.sitemap?.exists,
  }
}

// Una corrida de la IA sobre los datos ya leídos: devuelve el JSON parseado
// ({ score, components, items, negativeSignals }) y los tokens gastados. El score se
// calcula acá (lib/geoScore.js): la IA solo puntúa los componentes. Si devuelve JSON
// inválido o le falta un componente se reintenta UNA vez antes de fallar.
async function analyzeWithAi(prompt, { workspaceId, userId, logTag }) {
  // Suficiente para 5-10 items con descripción/acción/impacto + negativeSignals sin
  // truncar a mitad del JSON (4096 se quedaba corto y producía "Unexpected end of
  // JSON input" — JSON incompleto, no inválido; sanitizeTrailingCommas no lo arregla).
  const MAX_OUTPUT_TOKENS = 8192
  const MAX_ATTEMPTS = 2
  let result = null
  let totalTokens = 0
  let lastParseErr = null
  let lastTruncated = false
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const message = await anthropic.messages.create({
      model:      'claude-haiku-4-5-20251001',
      max_tokens: MAX_OUTPUT_TOKENS,
      // Sin `temperature`: desde la API 2026-10-21 (SDK 1.x) da 400 en todo modelo.
      // Antes iba 0 (0.3 en el reintento) para que los mismos datos puntuaran parecido;
      // con el muestreo por defecto el reintento ya no repite el mismo JSON roto.
      system:     SYSTEM_PROMPT,
      messages:   [{ role: 'user', content: prompt }],
    })
    await logTokens('geoAudit', userId, message.usage, workspaceId)
    totalTokens += (message.usage.input_tokens ?? 0) + (message.usage.output_tokens ?? 0)
    lastTruncated = message.stop_reason === 'max_tokens'
    try {
      const parsed = parseAuditResult(message.content[0].text)
      const components = normalizeComponents(parsed.components)
      result = { ...parsed, components, score: computeGeoScore(components) }
      lastParseErr = null
      break
    } catch (err) {
      lastParseErr = err
      console.error(`[GeoAudit] Respuesta inválida de la IA (intento ${attempt}/${MAX_ATTEMPTS}) en ${logTag}${lastTruncated ? ' — respuesta TRUNCADA por max_tokens' : ''}: ${err.message}`)
      if (err.rawText) console.error(`[GeoAudit] Respuesta cruda (intento ${attempt}):`, err.rawText.slice(0, 2000))
    }
  }
  if (lastParseErr) {
    if (lastTruncated) lastParseErr.message = 'La respuesta de la IA se cortó por longitud antes de terminar. Probá analizar de nuevo.'
    throw lastParseErr
  }
  return { result, totalTokens }
}

// Los 6 componentes como enteros, en la forma de las columnas de GeoAudit.
function componentColumns(components = {}) {
  return {
    citability:     Number(components.citability),
    brandAuthority: Number(components.brandAuthority),
    eeat:           Number(components.eeat),
    technical:      Number(components.technical),
    schema:         Number(components.schema),
    platforms:      Number(components.platforms),
  }
}

async function runGeoAnalysis(auditId, workspaceId, projectId, url, userId, { maxExtraPages = 3 } = {}) {
  try {
    // 1. Mark as running
    await prisma.geoAudit.update({
      where: { id: auditId },
      data:  { status: 'running', errorMsg: 'Conectando con el sitio…' },
    })

    // Verificar presupuesto mensual antes de llamar a Claude
    const { hasTokenBudget } = require('../lib/tokenBudget')
    if (!(await hasTokenBudget(workspaceId))) {
      await prisma.geoAudit.update({ where: { id: auditId }, data: { status: 'failed', errorMsg: 'Límite mensual de tokens de IA alcanzado.' } })
      return
    }

    // 2-3. Leer el sitio (home + páginas extra) y, en paralelo, los datos del proyecto
    const [site, project, briefs] = await Promise.all([
      collectSiteData(url, { maxExtraPages, onStep: step => setStep(auditId, step), logTag: `audit ${auditId}` }),
      prisma.project.findUnique({
        where:  { id: projectId },
        select: { name: true, websiteUrl: true, domainRating: true, domainRatingAt: true },
      }),
      // Datos duros del negocio para el prompt (ver lib/businessFacts.js): el análisis
      // leía solo el domainRating, así que la IA no tenía ningún dato real con el que
      // trabajar — y los inventaba.
      prisma.projectBrief.findMany({
        where:  { projectId, workspaceId, type: { in: ['marca', 'seo_sem'] } },
        select: { type: true, answers: true },
      }),
    ])
    const { pageData, robotsData, llmsData, aiDiscovery, extraPages, napRows } = site

    // 4-6. Call Claude y parsear
    await setStep(auditId, 'Analizando con IA (esto puede tardar unos segundos)…')
    const previousRunContext = await buildPreviousRunContext(projectId, workspaceId, auditId, pageData)
    const prompt = buildPrompt(url, pageData, robotsData, llmsData, aiDiscovery, previousRunContext, project, extraPages, napRows, briefs)
    const { result: aiResult, totalTokens } = await analyzeWithAi(prompt, { workspaceId, userId, logTag: `audit ${auditId}` })
    const { replaced: factGuardReplaced, dropped: factGuardDropped, ...result } = guardAiFacts(aiResult, site, { project, briefs })

    const { score, components, items, negativeSignals } = result

    // Enrich rawData with page metadata needed for schema generation. En la home no se
    // cuentan Article ni BreadcrumbList como faltantes: el generador de Schema.org los
    // proponía para la página principal de un negocio.
    const IMPORTANT_FOR_PAGE = importantSchemaTypesFor(url)
    const schemasPresent = pageData.schemaTypes ?? []
    const schemasAnyPage = [...new Set([...schemasPresent, ...extraPages.flatMap(p => p.schemaTypes ?? [])])]
    // `schemasMissing` sigue acotado al home (hay audits viejos guardados con ese campo y
    // esa semántica), aunque ahora resuelve subtipos; lo que el generador usa es
    // `schemasMissingAnyPage`, que mira TODAS las páginas rastreadas. Antes el generador
    // proponía crear Article/BreadcrumbList/FAQPage porque no estaban en el home, aunque
    // estuvieran en las notas y en las internas — y un LocalBusiness que ya existía como
    // AutoRental.
    const schemasMissing        = missingSchemaTypes(schemasPresent, IMPORTANT_FOR_PAGE)
    const schemasMissingAnyPage = missingSchemaTypes(schemasAnyPage, IMPORTANT_FOR_PAGE)
    const enrichedRaw = JSON.stringify({
      ...result,
      schemasPresent,
      schemasMissing,
      schemasMissingAnyPage,
      meta: { title: pageData.title, description: pageData.description, h2: pageData.h2 },
      // v1 = metodología original (llms.txt/endpoints inventados como alta prioridad, % fijos
      // de Princeton KDD 2024); v2 = reponderada 2026 (ver METODOLOGÍA GEO en buildPrompt).
      // Permite explicar saltos de score entre corridas que no vienen de un cambio real del sitio.
      // v4 = contenido casi completo y más señales como hechos (lib/geoScore.js).
      // v3 = score calculado en código, rúbrica por puntos y señales corregidas (lib/geoScore.js).
      methodologyVersion: METHODOLOGY_VERSION,
      // Multi-página (#4/#9): schemasPresent/schemasMissing de arriba siguen siendo SOLO del
      // home a propósito (generateLlmsTxt/generateSchemaOrg asumen esa página semilla) — esto
      // es aparte, el agregado de todas las páginas rastreadas.
      pagesCrawled: 1 + extraPages.length,
      schemasPresentAnyPage: schemasAnyPage,
      // El NAP leído del JSON-LD en vivo: lo reusa el generador de Schema.org para no
      // tener que inventar nombre/teléfono/dirección (ver lib/businessFacts.js).
      napRows,
      // El frontend mostraba el botón "Generar llms.txt" buscando la palabra "llms" en
      // cualquier finding — pero desde la metodología v2 la IA puede mencionar llms.txt
      // aunque YA exista (de baja prioridad, ver sección LLMS.TXT del prompt), disparando
      // el botón igual. Señal real en vez de texto: si ya existe, no hay nada que generar.
      llmsTxtExists: llmsData.exists,
      // Señales on-page sin IA, en la misma forma que las del análisis de un competidor.
      signals: computeGeoSignals(site),
      // Lo que geoFactGuard reemplazó por placeholder (dato duro sin fuente): queda a la
      // vista para auditar si el filtro se pasa o se queda corto.
      factGuardReplaced,
      // Hallazgos enteros descartados por proponer algo que las reglas prohíben (Article/
      // BreadcrumbList en la home, markup de reseñas), con el motivo.
      factGuardDropped,
    })

    // 7. Save completed result
    await setStep(auditId, 'Guardando resultados…')
    await prisma.geoAudit.update({
      where: { id: auditId },
      data: {
        status:          'completed',
        score:           Number(score),
        ...componentColumns(components),
        findings:        JSON.stringify(items ?? []),
        recommendations: JSON.stringify(negativeSignals ?? []),
        rawData:         enrichedRaw,
        tokensUsed:      totalTokens,
        errorMsg:        null,
      },
    })
  } catch (err) {
    console.error(`[geoAudit] Error en audit ${auditId}:`, err.message)
    await prisma.geoAudit.update({
      where: { id: auditId },
      data: {
        status:   'failed',
        errorMsg: err.message?.slice(0, 500) ?? 'Error desconocido',
      },
    }).catch(e => console.error('[GeoAudit] Error al marcar audit como fallido:', e.message))
  }
}

// ─── Cron: audit mensual automático ───────────────────────────────────────────

/**
 * Ejecutado el 1° de cada mes: corre un GeoAudit para todos los proyectos
 * que tienen websiteUrl configurada.
 */
async function runAllMonthlyGeoAudits() {
  const { enabledWorkspaceIds } = require('../lib/featureFlags')
  const enabled = await enabledWorkspaceIds('marketing')
  const projects = enabled.size === 0 ? [] : await prisma.project.findMany({
    where:  { websiteUrl: { not: null }, active: true, workspaceId: { in: [...enabled] }, ...MARKETING_PROJECT_WHERE },
    select: { id: true, workspaceId: true, websiteUrl: true },
  })

  console.log(`[GeoAudit] Iniciando audit mensual para ${projects.length} proyecto(s)...`)
  let done = 0
  const period = chainPeriod()

  for (const project of projects) {
    // Un proyecto ya auditado este período no se vuelve a auditar si la cadena se
    // retoma (auditoría 8.2): cada corrida crea un GeoAudit nuevo y consume IA.
    try { await runScope('GeoAudit', period, project.id, async () => {
      const raw = /^https?:\/\//i.test(project.websiteUrl)
        ? project.websiteUrl
        : 'https://' + project.websiteUrl
      let url
      try { url = new URL(raw).href } catch { return }

      const audit = await prisma.geoAudit.create({
        data: {
          workspaceId: project.workspaceId,
          projectId:   project.id,
          url,
          status: 'running',
        },
      })

      // Llamada directa (con await) en lugar de setImmediate — el cron espera.
      // maxExtraPages más chico que el default on-demand (3): esto corre secuencial,
      // primero en MONTHLY_CHAIN, con una sola ventana de 6hs compartida con otros 15
      // jobs — cada página extra por proyecto suma tiempo a esa cadena completa.
      await runGeoAnalysis(audit.id, project.workspaceId, project.id, url, null, { maxExtraPages: 1 })
      done++
    }) } catch (err) {
      console.error(`[GeoAudit] Error en proyecto ${project.id}:`, err.message)
    }
  }

  console.log(`[GeoAudit] ${done}/${projects.length} audits completados.`)
}

module.exports = { runGeoAnalysis, runAllMonthlyGeoAudits, collectSiteData, computeGeoSignals, analyzeWithAi, componentColumns, flattenJsonLd, extractPageData, pickExtraSeeds, fetchRecentBlogPostUrl, buildPrompt, guardAiFacts, isHomePage, importantSchemaTypesFor }
