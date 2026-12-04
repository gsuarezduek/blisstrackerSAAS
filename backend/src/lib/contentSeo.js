// Lógica pura (sin I/O) del inventario SEO del blog: identidad de una URL, de
// qué idioma es, qué alertas salen de comparar dos ventanas de Search Console,
// y cómo se lee un sitemap o la respuesta de la API de WordPress.
//
// Separado de los servicios para poder testear las reglas sin mocks de Prisma
// ni de Search Console — mismo criterio que cannibalAnalysis.js y
// recurrence.service.js, que son los otros dos lugares del repo donde una
// decisión del producto vive en una función pura.

const cheerio = require('cheerio')
const { detectLanguage, normalizeUrlForCompare } = require('./cannibalAnalysis')
const { CONTENT_LANGUAGE_KEYS } = require('./contentCatalog')

// ── Identidad de una URL ────────────────────────────────────────────────────
// La misma normalización que usa el análisis de canibalización: host en
// minúsculas, sin barra final. Que las dos secciones comparen URLs igual es
// lo que permite que una alerta de acá apunte a un conflicto de allá.
const normalizeUrl = normalizeUrlForCompare

// ── Idioma ──────────────────────────────────────────────────────────────────

/**
 * Idioma de una URL por el prefijo de su ruta (/en/, /pt-br/…), restringido al
 * catálogo de Contenido. Una URL sin prefijo es la del idioma principal del
 * sitio, que el sitio decide: por eso `defaultLanguage` es un parámetro y no un
 * valor fijo — en MDZ las notas sin prefijo son español, en otro cliente podrían
 * ser inglés.
 *
 * Devuelve null si el prefijo es de un idioma que no está en el catálogo: es
 * preferible dejar el campo vacío a etiquetar una nota en francés como española.
 */
function languageFromUrl(url, defaultLanguage = null) {
  const detected = detectLanguage(url)
  if (detected === 'default') {
    return CONTENT_LANGUAGE_KEYS.includes(defaultLanguage) ? defaultLanguage : null
  }
  return CONTENT_LANGUAGE_KEYS.includes(detected) ? detected : null
}

// ── Keywords ────────────────────────────────────────────────────────────────

/**
 * Forma comparable de una keyword: sin tildes, sin mayúsculas, sin espacios de
 * más. Se compara lo que una persona escribió en la ficha contra lo que
 * devuelve Google, que son dos fuentes distintas de la misma frase — "Alquiler
 * de Autos" y "alquiler de autos" son la misma keyword, y nadie va a escribirla
 * dos veces igual.
 */
function normalizeKeyword(value) {
  return String(value ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Identidad de una keyword asignada: idioma + keyword normalizada. **El idioma
 * es parte de la clave**, igual que en el análisis de canibalización
 * (`CannibalResolution` guarda `query` + `language`), porque dos notas compiten
 * sólo si van al MISMO resultado de búsqueda. La versión en español y la
 * versión en inglés de la misma nota no se canibalizan: son dos SERPs
 * distintos, y marcarlas como conflicto convertía cada grupo de traducciones en
 * una alerta falsa — justo el escenario más común en un blog multi-idioma.
 *
 * Una nota sin idioma cargado va al bucket 'default' (el mismo nombre que usa
 * `detectLanguage`): se compara contra las otras sin idioma y no contra las que
 * sí lo tienen. Conservador a propósito — sin saber a qué mercado apunta no se
 * puede afirmar que le esté robando el ranking a nadie.
 */
function keywordOwnerKey(language, keyword) {
  const lang = CONTENT_LANGUAGE_KEYS.includes(language) ? language : 'default'
  return `${lang}\u0000${normalizeKeyword(keyword)}`
}

/**
 * Mapa (idioma + keyword normalizada) → quién la tiene asignada. Si dos piezas
 * del MISMO idioma declaran la misma keyword gana la PRIMERA de la lista (las
 * piezas llegan ordenadas), y la segunda se entera por la alerta de
 * solapamiento — que es justamente el caso que hay que ver, no uno a resolver
 * en silencio pisando el mapa.
 *
 * @param {Array} pieces — [{ id, title, language, seoKeyword, seoKeywords: string[] }]
 */
function buildKeywordOwners(pieces = []) {
  const owners = new Map()
  for (const p of pieces) {
    const entries = [
      [p.seoKeyword, true],
      ...(Array.isArray(p.seoKeywords) ? p.seoKeywords.map(k => [k, false]) : []),
    ]
    for (const [kw, primary] of entries) {
      if (!normalizeKeyword(kw)) continue
      const key = keywordOwnerKey(p.language, kw)
      if (owners.has(key)) continue
      owners.set(key, { pieceId: p.id, title: p.title, primary })
    }
  }
  return owners
}

// ── Alertas ─────────────────────────────────────────────────────────────────

// CTR que se espera en cada posición media. No son números nuestros sino el
// orden de magnitud público de cualquier estudio de CTR por posición; lo que
// importa acá no es el valor exacto sino que un 2% signifique cosas distintas en
// la posición 2 (malísimo) y en la 9 (normal). Comparar contra un umbral plano
// —"CTR < 5%"— marcaba como problema toda nota que rankea en la segunda mitad
// de la primera página, que es la mayoría.
const EXPECTED_CTR_BY_POSITION = [
  [1, 0.27], [2, 0.15], [3, 0.11], [4, 0.08], [5, 0.06],
  [6, 0.045], [7, 0.035], [8, 0.03], [9, 0.025], [10, 0.022],
]
const EXPECTED_CTR_PAGE_TWO = 0.01 // posiciones 11-20

function expectedCtr(position) {
  if (!Number.isFinite(position) || position <= 0) return 0
  const rounded = Math.round(position)
  const hit = EXPECTED_CTR_BY_POSITION.find(([pos]) => pos === rounded)
  if (hit) return hit[1]
  return rounded <= 20 ? EXPECTED_CTR_PAGE_TWO : 0
}

// Umbrales. Todos tienen un piso de volumen: sin él, una nota que pasó de 2
// clics a 1 figura como "perdió el 50% del tráfico" y la lista de alertas se
// llena de ruido que nadie puede accionar.
//
// `losing_traffic` mide la caída con UNA métrica, elegida por el volumen del
// período anterior:
//   - con ≥10 clics previos, los clics (es lo que se pierde de verdad);
//   - si no, las impresiones, con ≥30 previas. Es el caso de una nota que casi
//     no recibe clics (0 → 0): lo único que puede caer es la visibilidad.
// El piso de clics se queda en 10 y no baja a 3: con 3, pasar de 4 clics a 2 es
// "−50%, crítico", que es exactamente el ruido que el piso existe para evitar.
// Debajo de 10 clics la nota igual se mide, por impresiones.
const MIN_PREV_CLICKS_TO_COMPARE      = 10   // clics previos para comparar por clics
const MIN_PREV_IMPRESSIONS_TO_COMPARE = 30   // impresiones previas para comparar por impresiones (o por posición)
const CLICKS_DROP                = 0.30 // -30% de clics
const CLICKS_DROP_CRITICAL       = 0.50
const IMPRESSIONS_DROP           = 0.30 // -30% de impresiones (notas sin clics suficientes)
const IMPRESSIONS_DROP_CRITICAL  = 0.50
// La caída de posición SOLA no es pérdida de tráfico: la posición es un
// promedio, y cuando una nota empieza a aparecer en más consultas (algunas en
// puestos bajos) el promedio empeora mientras las impresiones se multiplican.
// Por eso es una alerta aparte, `position_drop`, de severidad info.
const POSITION_DROP              = 3    // posiciones perdidas
const POSITION_DROP_MAX_PREV     = 20   // caer de la 45 a la 60 no es noticia: nunca estuvo en juego
const MIN_IMPRESSIONS_FOR_POSITION = 50 // impresiones actuales: con menos, la posición de hoy también es ruido
const IMPRESSIONS_GROWTH         = 0.50 // +50% de impresiones: la posición bajó porque la nota se amplió
const MIN_IMPRESSIONS_FOR_CTR    = 100  // "muchas impresiones" del pedido
const CTR_RATIO                  = 0.5  // menos de la mitad del CTR esperado para esa posición
const CRITICAL_IMPRESSIONS       = 500
const MIN_IMPRESSIONS_FOR_OVERLAP = 20  // una keyword que trae 3 impresiones no es una disputa
// Consultas navegacionales (el nombre de un lugar o de la marca): Google las
// resuelve con Maps o el panel de conocimiento y casi nadie entra a un blog.
// Si son la mayoría de las impresiones de la nota, el CTR esperado se achica.
const NAVIGATIONAL_SHARE         = 0.5  // ≥50% de las impresiones de las consultas principales
const NAVIGATIONAL_CTR_FACTOR    = 0.2  // posición 2: ~3% en vez de 15%
const NAVIGATIONAL_MAX_WORDS     = 4    // sin contar stopwords

function pct(value) { return Math.round(value * 100) }

/**
 * Variación porcentual contra el período anterior. `null` cuando no hay con qué
 * comparar (la nota no aparecía): distinto de 0%, que es "no cambió".
 */
function deltaPct(current, previous) {
  if (previous == null) return null
  if (previous === 0) return current > 0 ? 100 : 0
  return Math.round(((current - previous) / previous) * 100)
}

/** Posiciones perdidas (positivo = empeoró), o null si no hay con qué comparar. */
function positionLost(current, previous) {
  if (previous.position == null || !(previous.position > 0)) return null
  if (previous.position > POSITION_DROP_MAX_PREV) return null
  if ((previous.impressions ?? 0) < MIN_PREV_IMPRESSIONS_TO_COMPARE) return null
  if ((current.impressions ?? 0) < MIN_IMPRESSIONS_FOR_POSITION) return null
  return current.position - previous.position
}

/**
 * `losing_traffic` — sólo cuando se pierde algo de verdad: clics o, en notas
 * sin clics suficientes, impresiones. Nunca sale si las impresiones subieron y
 * los clics no bajaron. La caída de posición se agrega al mensaje como
 * contexto, pero no alcanza para dispararla (ver `positionDropAlert`).
 */
function losingTrafficAlert(current, previous) {
  if (!previous) return null

  const { clicks, impressions, position } = current
  const prevClicks = previous.clicks ?? 0
  const prevImpressions = previous.impressions ?? 0
  const reasons = []
  let severity = null

  if (prevClicks >= MIN_PREV_CLICKS_TO_COMPARE) {
    const drop = (prevClicks - clicks) / prevClicks
    if (drop >= CLICKS_DROP) {
      reasons.push(`${pct(drop)}% menos de clics (${prevClicks} → ${clicks})`)
      severity = drop >= CLICKS_DROP_CRITICAL ? 'critical' : 'warning'
    }
  } else if (prevImpressions >= MIN_PREV_IMPRESSIONS_TO_COMPARE && clicks <= prevClicks) {
    const drop = (prevImpressions - impressions) / prevImpressions
    if (drop >= IMPRESSIONS_DROP) {
      reasons.push(`${pct(drop)}% menos de impresiones (${prevImpressions} → ${impressions})`)
      severity = drop >= IMPRESSIONS_DROP_CRITICAL ? 'critical' : 'warning'
    }
  }

  if (!severity) return null

  // Search Console da la posición como promedio: sube cuando empeora.
  const lost = positionLost(current, previous)
  if (lost != null && lost >= POSITION_DROP) {
    reasons.push(`bajó ${lost.toFixed(1)} posiciones (${previous.position.toFixed(1)} → ${position.toFixed(1)})`)
  }

  return {
    code: 'losing_traffic',
    severity,
    message: `Pierde tráfico: ${reasons.join(' y ')}.`,
    data: {
      clicks, prevClicks: previous.clicks,
      impressions, prevImpressions: previous.impressions,
      position, prevPosition: previous.position,
      clicksDelta: deltaPct(clicks, previous.clicks),
      impressionsDelta: deltaPct(impressions, previous.impressions),
    },
  }
}

/**
 * `position_drop` (info) — la posición media empeoró ≥3 puestos estando en el
 * top 20, con volumen en las dos ventanas, pero sin pérdida de clics ni de
 * impresiones. Es un dato para mirar, no un problema: si las impresiones
 * subieron, lo más probable es que la nota empezó a aparecer en más consultas.
 */
function positionDropAlert(current, previous) {
  if (!previous) return null
  const lost = positionLost(current, previous)
  if (lost == null || lost < POSITION_DROP) return null

  const impressionsDelta = deltaPct(current.impressions, previous.impressions)
  const grew = (previous.impressions ?? 0) > 0 &&
    (current.impressions - previous.impressions) / previous.impressions > IMPRESSIONS_GROWTH
  const range = `${previous.position.toFixed(1)} → ${current.position.toFixed(1)}`

  return {
    code: 'position_drop',
    severity: 'info',
    message: grew
      ? `Bajó la posición media (${range}), pero las impresiones subieron ${fmtSigned(impressionsDelta)}%: suele ser porque la nota empezó a aparecer en más consultas.`
      : `Bajó la posición media (${range}). Si las impresiones subieron, suele ser porque la nota empezó a aparecer en más consultas.`,
    data: {
      position: current.position, prevPosition: previous.position,
      impressions: current.impressions, prevImpressions: previous.impressions,
      impressionsDelta, impressionsGrew: grew,
    },
  }
}

function fmtSigned(n) { return n > 0 ? `+${n}` : String(n) }

// ── Consultas navegacionales ───────────────────────────────────────────────

// Palabras que no cuentan para el largo ni para el match: "cerro de la gloria"
// son dos palabras significativas.
const NAVIGATIONAL_STOPWORDS = new Set([
  'el', 'la', 'los', 'las', 'de', 'del', 'en', 'al', 'a', 'y', 'e',
  'the', 'of', 'in', 'and',
  'o', 'da', 'do', 'das', 'dos', 'na', 'no',
])

// Modificadores que revelan una intención informacional o transaccional: con
// uno de estos, la consulta ya no es "sólo el nombre" y el usuario sí busca un
// contenido. Ya normalizados (sin tildes). Ampliable sin tocar la lógica.
const INTENT_MODIFIERS = new Set([
  // español
  'como', 'que', 'cual', 'cuales', 'donde', 'cuando', 'cuanto', 'cuanta', 'por', 'para',
  'mejor', 'mejores', 'precio', 'precios', 'costo', 'tarifa', 'tarifas', 'barato', 'baratos',
  'alquiler', 'alquilar', 'renta', 'rentar', 'reserva', 'reservar', 'comprar',
  'horario', 'horarios', 'llegar', 'ir', 'tips', 'consejos', 'guia', 'recorrido', 'itinerario',
  'hacer', 'ver', 'visitar', 'cerca', 'historia', 'requisitos', 'entrada', 'entradas',
  // inglés
  'how', 'what', 'where', 'when', 'which', 'why', 'best', 'top', 'price', 'prices', 'cost',
  'cheap', 'rent', 'rental', 'hire', 'book', 'guide', 'tips', 'things', 'near', 'hours', 'tickets',
  // portugués
  'onde', 'quando', 'qual', 'melhor', 'melhores', 'preco', 'aluguel', 'alugar', 'dicas', 'guia', 'fazer', 'chegar',
])

function significantWords(text) {
  return normalizeKeyword(text)
    .split(/[^a-z0-9ñ]+/)
    .filter(w => w && !NAVIGATIONAL_STOPWORDS.has(w))
}

/**
 * ¿La consulta es navegacional? Es decir: el usuario escribió el nombre de algo
 * (un lugar, la marca) y no una pregunta. Google resuelve esas búsquedas con
 * Maps o el panel de conocimiento, y casi nadie hace clic en un blog — reescribir
 * el título no cambia eso.
 *
 * Que la consulta coincida con la keyword de la nota NO alcanza (casi todas las
 * notas aparecen por su propia keyword): lo que la vuelve navegacional es que
 * sea SÓLO el nombre, sin modificador. "cerro de la gloria mendoza" sí (un lugar
 * más una ciudad); "cómo llegar al cerro de la gloria" no.
 *
 * Condiciones: corta (≤4 palabras significativas), sin modificadores de
 * intención, y (todas sus palabras están en el título o en la keyword principal
 * de la nota, o contiene un término de marca confirmado del proyecto).
 *
 * Limitación conocida: un término genérico corto que también está en el título
 * ("bodegas mendoza" en «Las mejores bodegas de Mendoza») pasa como
 * navegacional. Sólo baja la severidad de `low_ctr`, no la oculta.
 */
function isNavigationalQuery(query, { title = '', ownKeywords = [], brandTerms = [] } = {}) {
  const words = significantWords(query)
  if (words.length === 0) return false

  // La marca primero, y descontando sus palabras: "mdz rent a car" es el
  // nombre de la empresa aunque "rent" sea un modificador. Lo que queda
  // alrededor de la marca ("mendoza") sigue las mismas reglas que el resto.
  const normalizedQuery = ` ${words.join(' ')} `
  const brand = brandTerms
    .map(term => significantWords(term))
    .find(tw => tw.length > 0 && normalizedQuery.includes(` ${tw.join(' ')} `))
  if (brand) {
    const rest = words.filter(w => !brand.includes(w))
    return rest.length < NAVIGATIONAL_MAX_WORDS && !rest.some(w => INTENT_MODIFIERS.has(w))
  }

  if (words.length > NAVIGATIONAL_MAX_WORDS) return false
  if (words.some(w => INTENT_MODIFIERS.has(w))) return false

  // La entidad de la nota: su título y su keyword PRINCIPAL. Las secundarias no
  // entran — son variantes que alguien declaró, no el nombre de lo que trata.
  const entity = new Set([
    ...significantWords(title),
    ...significantWords(ownKeywords[0] ?? ''),
  ])
  return words.every(w => entity.has(w))
}

/**
 * Qué parte de las impresiones de las consultas principales es navegacional.
 * Devuelve { share (0–1), queries: string[] } ordenadas por impresiones.
 */
function navigationalProfile(topQueries = [], ctx = {}) {
  const total = topQueries.reduce((sum, q) => sum + (q.impressions ?? 0), 0)
  if (total === 0) return { share: 0, queries: [] }
  const nav = topQueries
    .filter(q => isNavigationalQuery(q.query, ctx))
    .sort((a, b) => (b.impressions ?? 0) - (a.impressions ?? 0))
  const navImpressions = nav.reduce((sum, q) => sum + (q.impressions ?? 0), 0)
  return { share: navImpressions / total, queries: nav.map(q => q.query) }
}

const SEVERITY_DOWN = { critical: 'warning', warning: 'info', info: 'info' }

function lowCtrAlert(current, { topQueries = [], ownKeywords = [], title = '', brandTerms = [] } = {}) {
  const { clicks, impressions, ctr, position } = current
  if (impressions < MIN_IMPRESSIONS_FOR_CTR) return null
  const baseExpected = expectedCtr(position)
  // Fuera de las dos primeras páginas el CTR bajo es la consecuencia de la
  // posición, no del título: reescribir el meta no lo arregla.
  if (baseExpected === 0) return null

  const nav = navigationalProfile(topQueries, { title, ownKeywords, brandTerms })
  const navigational = nav.share >= NAVIGATIONAL_SHARE
  const expected = navigational ? baseExpected * NAVIGATIONAL_CTR_FACTOR : baseExpected
  if (ctr >= expected * CTR_RATIO) return null

  const baseSeverity = impressions >= CRITICAL_IMPRESSIONS ? 'critical' : 'warning'
  const ctrText = `CTR ${(ctr * 100).toFixed(1)}%`

  if (navigational) {
    const sample = nav.queries.slice(0, 3)
    return {
      code: 'low_ctr',
      // Un escalón menos y nunca crítica: lo más probable es que el CTR bajo
      // sea de la consulta, no del título.
      severity: SEVERITY_DOWN[baseSeverity],
      message: `${impressions} impresiones y ${clicks} clics (${ctrText}). La mayoría de las consultas parecen navegacionales (${sample.map(q => `«${q}»`).join(', ')}${nav.queries.length > sample.length ? ', …' : ''}): revisá si la consulta es navegacional (Google la resuelve con Maps o el panel de conocimiento) antes de reescribir título y meta.`,
      data: {
        impressions, clicks, ctr, expectedCtr: expected, position,
        navigational: true,
        navigationalShare: Math.round(nav.share * 100) / 100,
        navigationalQueries: sample,
      },
    }
  }

  return {
    code: 'low_ctr',
    severity: baseSeverity,
    message: `${impressions} impresiones y sólo ${clicks} clics (${ctrText}, se espera ~${pct(expected)}% en la posición ${position.toFixed(1)}). Revisá si la consulta es navegacional; si no lo es, conviene reescribir título y meta descripción.`,
    data: {
      impressions, clicks, ctr, expectedCtr: expected, position,
      navigational: false,
      navigationalShare: Math.round(nav.share * 100) / 100,
    },
  }
}

/**
 * Keywords por las que esta nota aparece y que YA tiene asignadas otra pieza.
 * Es la puerta de entrada al módulo de canibalización que ya existe: acá se
 * detecta el solapamiento a nivel de inventario (dos notas apuntando a lo
 * mismo), y el análisis de canibalización es el que mira si además se están
 * robando el ranking en Google.
 *
 * `resolvedQueries` son las queries que el equipo ya marcó como resueltas en
 * ese módulo: volver a alertarlas acá sería pedirle dos veces el mismo trabajo.
 */
function keywordOverlapAlerts({ pieceId, language = null, ownKeywords = [], topQueries = [], keywordOwner, resolvedQueries }) {
  if (!keywordOwner || keywordOwner.size === 0) return []

  // La keyword propia primero: un choque declarado (dos piezas con la misma
  // keyword principal) no depende de que Google ya las muestre.
  const candidates = [
    ...ownKeywords.map(kw => ({ query: kw, impressions: null, declared: true })),
    ...topQueries.map(q => ({ query: q.query, impressions: q.impressions, declared: false })),
  ]

  const alerts = []
  const seen = new Set()
  for (const { query, impressions, declared } of candidates) {
    const bare = normalizeKeyword(query)
    if (!bare || seen.has(bare)) continue
    // Se busca al dueño EN EL IDIOMA DE ESTA NOTA: una consulta que trae a una
    // nota en inglés sólo puede chocar con otra nota en inglés.
    const key = keywordOwnerKey(language, query)

    const owner = keywordOwner.get(key)
    if (!owner || owner.pieceId === pieceId) continue
    if (resolvedQueries?.has(String(query).trim().toLowerCase())) continue
    if (!declared && (impressions ?? 0) < MIN_IMPRESSIONS_FOR_OVERLAP) continue

    seen.add(bare)
    alerts.push({
      code: 'keyword_overlap',
      severity: owner.primary && !declared ? 'warning' : 'info',
      message: declared
        ? `«${query}» también está asignada a «${owner.title}».`
        : `Aparece para «${query}», que es la keyword de «${owner.title}». Puede estar canibalizando.`,
      data: { query, otherPieceId: owner.pieceId, otherPieceTitle: owner.title, impressions, declared },
    })
  }
  return alerts
}

const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 }

// Las alertas que el equipo puede marcar "No aplica" desde la ficha. El
// solapamiento de keywords no: su veredicto vive en Canibalización.
const DISMISSABLE_ALERT_CODES = new Set(['losing_traffic', 'position_drop', 'low_ctr'])

/**
 * Las alertas de una nota, ordenadas por gravedad.
 *
 * @param {object}   current   — { clicks, impressions, ctr, position }
 * @param {object?}  previous  — mismos campos del período anterior, o null
 * @param {Array}    topQueries— [{ query, impressions, … }]
 * @param {string[]} ownKeywords — la principal primero
 * @param {string?}  language  — idioma de la nota, para resolver el dueño de una keyword
 * @param {string}   title     — título de la nota (para detectar consultas navegacionales)
 * @param {string[]} brandTerms— términos de marca confirmados (`Project.cannibalBrandTerms`)
 * @param {Map}      keywordOwner — ver buildKeywordOwners
 * @param {Set?}     resolvedQueries — queries ya resueltas en Canibalización
 */
function computeAlerts({ pieceId, language = null, title = '', brandTerms = [], current, previous = null, topQueries = [], ownKeywords = [], keywordOwner, resolvedQueries } = {}) {
  if (!current) return []
  const losing = losingTrafficAlert(current, previous)
  const alerts = [
    losing,
    // Si ya hay pérdida real, la posición va como contexto en su mensaje: no
    // se repite como alerta aparte.
    losing ? null : positionDropAlert(current, previous),
    lowCtrAlert(current, { topQueries, ownKeywords, title, brandTerms }),
    ...keywordOverlapAlerts({ pieceId, language, ownKeywords, topQueries, keywordOwner, resolvedQueries }),
  ].filter(Boolean)

  return alerts.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
}

/**
 * Tendencia de una nota, para el filtro de la tabla. Se calcula sobre los clics
 * porque es lo que el inventario ordena y lo que el equipo mira primero.
 * 'nuevo' = sin período anterior con qué comparar.
 */
const TREND_FLAT_PCT = 10 // variaciones menores son ruido de la ventana móvil

function trendOf(stat) {
  if (!stat || stat.prevClicks == null) return 'nuevo'
  const delta = deltaPct(stat.clicks, stat.prevClicks)
  if (delta == null) return 'nuevo'
  if (delta > TREND_FLAT_PCT) return 'sube'
  if (delta < -TREND_FLAT_PCT) return 'baja'
  return 'estable'
}

// ── Importación: sitemap ────────────────────────────────────────────────────

const MAX_SITEMAP_URLS = 2000

/**
 * Lee un sitemap. Devuelve las URLs y, si es un índice de sitemaps, los
 * sitemaps hijos para que el servicio decida si los sigue — un sitio mediano
 * tiene un índice con 10 sitemaps y bajarlos todos sin control es cómo se
 * importan 20.000 URLs de una.
 */
function parseSitemap(xml) {
  const $ = cheerio.load(xml ?? '', { xmlMode: true })

  const sitemaps = $('sitemapindex > sitemap > loc')
    .map((_, el) => $(el).text().trim())
    .get()
    .filter(Boolean)

  const urls = $('urlset > url')
    .map((_, el) => {
      const loc = $(el).find('loc').first().text().trim()
      if (!loc) return null
      const lastmod = $(el).find('lastmod').first().text().trim() || null
      return { url: loc, lastmod }
    })
    .get()
    .filter(Boolean)
    .slice(0, MAX_SITEMAP_URLS)

  return { urls, sitemaps }
}

/**
 * Título a partir del slug de la URL, para las entradas que vienen de un
 * sitemap: un sitemap trae URLs, no títulos. Sin esto una importación de 65
 * notas deja 65 filas tituladas con la URL completa, ilegibles en la tabla.
 * Es un punto de partida editable, no la verdad: WordPress sí trae el título
 * real y por eso ese camino nunca pasa por acá.
 */
function titleFromUrl(url) {
  let slug = ''
  try {
    const { pathname } = new URL(url)
    slug = pathname.replace(/\/+$/, '').split('/').pop() || ''
  } catch {
    slug = String(url ?? '').split('/').filter(Boolean).pop() || ''
  }
  const text = decodeURIComponent(slug)
    .replace(/\.(html?|php|aspx?)$/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return url
  return text.charAt(0).toUpperCase() + text.slice(1)
}

// ── Importación: WordPress ──────────────────────────────────────────────────

/** Saca el texto de un campo de WP, que puede venir como string o como { rendered }. */
function wpText(field) {
  if (typeof field === 'string') return field
  if (field && typeof field.rendered === 'string') return field.rendered
  return ''
}

// Entidades con nombre que aparecen de verdad en los títulos de un blog en
// español o portugués. No es la tabla completa de HTML (son ~2000): las
// numéricas, que son la mayoría de lo que emite WordPress, se resuelven solas
// con un cálculo, y acá van las que se escriben con nombre.
const NAMED_ENTITIES = {
  quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', hellip: '…',
  ndash: '–', mdash: '—', laquo: '«', raquo: '»', deg: '°', euro: '€',
  lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú',
  ntilde: 'ñ', Ntilde: 'Ñ', uuml: 'ü', Uuml: 'Ü',
  atilde: 'ã', otilde: 'õ', Atilde: 'Ã', Otilde: 'Õ',
  ccedil: 'ç', Ccedil: 'Ç', agrave: 'à', Agrave: 'À',
  acirc: 'â', ecirc: 'ê', ocirc: 'ô', Acirc: 'Â', Ecirc: 'Ê', Ocirc: 'Ô',
  iquest: '¿', iexcl: '¡',
}

/**
 * Decodifica las entidades HTML que WordPress deja en los títulos
 * (&#8211;, &amp;, &iacute;…). El título se muestra tal cual en la tabla: sin
 * esto, la mitad del inventario de un sitio en español queda con basura.
 */
function decodeEntities(text) {
  return String(text ?? '')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    // `&amp;` se deja para el final: resolverlo acá convertiría "&amp;lt;" en
    // "<" cuando el texto original decía, literalmente, "&lt;".
    .replace(/&([a-zA-Z]+);/g, (match, name) => (name === 'amp' ? match : (NAMED_ENTITIES[name] ?? match)))
    .replace(/&amp;/g, '&')
    .trim()
}

/**
 * Normaliza la respuesta de /wp-json/wp/v2/posts. `translations` lo expone
 * Polylang cuando está instalado (un objeto { idioma: postId }); no todos los
 * sitios lo traen, así que vincular traducciones a partir de eso es
 * best-effort y nunca un requisito.
 */
function normalizeWpPosts(rows = []) {
  if (!Array.isArray(rows)) return []
  return rows
    .map(r => {
      const url = typeof r?.link === 'string' ? r.link.trim() : ''
      if (!url) return null
      return {
        wpId:         Number.isInteger(r.id) ? r.id : null,
        url,
        title:        decodeEntities(wpText(r.title)) || url,
        date:         typeof r.date_gmt === 'string' ? r.date_gmt : (typeof r.date === 'string' ? r.date : null),
        lang:         typeof r.lang === 'string' ? r.lang.slice(0, 2).toLowerCase() : null,
        translations: r.translations && typeof r.translations === 'object' ? r.translations : null,
      }
    })
    .filter(Boolean)
}

module.exports = {
  // identidad
  normalizeUrl,
  normalizeKeyword,
  languageFromUrl,
  // alertas
  expectedCtr,
  deltaPct,
  trendOf,
  buildKeywordOwners,
  computeAlerts,
  isNavigationalQuery,
  // importación
  titleFromUrl,
  parseSitemap,
  normalizeWpPosts,
  decodeEntities,
  // constantes expuestas para los tests y la documentación de los umbrales
  MIN_IMPRESSIONS_FOR_CTR,
  MIN_PREV_CLICKS_TO_COMPARE,
  MIN_PREV_IMPRESSIONS_TO_COMPARE,
  NAVIGATIONAL_SHARE,
  NAVIGATIONAL_CTR_FACTOR,
  DISMISSABLE_ALERT_CODES,
  MAX_SITEMAP_URLS,
}
