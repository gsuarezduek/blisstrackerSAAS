// Comparación GEO lado a lado: el sitio del proyecto contra el de un competidor.
// Puro (sin DB ni red), sobre las señales que arma computeGeoSignals en
// services/geoAudit.service.js. Ver "GEO de un competidor" en
// docs/claude/marketing-geo-seo.md.
//
// La IA da el score y los componentes de cada lado; esto da el "qué tiene uno y le falta
// al otro", que tiene que ser verificable: son hechos leídos del HTML, robots.txt y
// sitemap, no una opinión. Por eso no hay una segunda llamada a la IA para comparar.

// `good`: qué valor es el bueno. `bool` → true es lo bueno; `boolBad` → true es lo malo
// (noindex, SPA); `count` → más es mejor, pero solo cuenta como ventaja una diferencia
// que se note (ver countAdvantage). `task` es el título de la tarea que se le propone al
// proyecto cuando el competidor lo tiene y él no.
const SIGNALS = [
  { key: 'isNoindex',      kind: 'boolBad', label: 'Home indexable (sin noindex)',
    task: 'Quitar el meta robots noindex del home' },
  { key: 'likelySPA',      kind: 'boolBad', label: 'Contenido legible sin JavaScript',
    task: 'Servir el contenido principal en el HTML inicial (SSR o prerender) para que lo lean los crawlers de IA' },
  { key: 'blockedCitationBots', kind: 'bots', label: 'Bots de citación de IA permitidos en robots.txt',
    task: 'Permitir en robots.txt los bots de citación de IA bloqueados' },
  { key: 'hasOrgSchema',   kind: 'bool', label: 'Schema de negocio (Organization / LocalBusiness)',
    task: 'Agregar schema Organization o LocalBusiness con los datos del negocio' },
  { key: 'hasNapInSchema', kind: 'bool', label: 'Nombre, dirección o teléfono en el JSON-LD',
    task: 'Publicar nombre, dirección y teléfono en el JSON-LD del negocio' },
  { key: 'hasFaq',         kind: 'bool', label: 'Sección de preguntas frecuentes',
    task: 'Agregar una sección de preguntas frecuentes con respuestas directas' },
  { key: 'hasAuthor',      kind: 'bool', label: 'Autoría visible',
    task: 'Mostrar el autor de los contenidos (byline o author en el JSON-LD)' },
  // `since`: señal agregada después; las comparaciones guardadas sin ella no la muestran.
  { key: 'hasResponsiblePerson', kind: 'bool', label: 'Responsable del negocio identificado', since: true,
    task: 'Identificar al responsable del negocio con un schema Person vinculado a la organización' },
  { key: 'hasDates',       kind: 'bool', label: 'Fechas de publicación',
    task: 'Mostrar fechas de publicación y actualización en los contenidos' },
  { key: 'statsMatches',   kind: 'count', label: 'Datos y cifras en el home', min: 3,
    task: 'Sumar datos concretos y cifras al contenido del home' },
  { key: 'externalLinks',  kind: 'count', label: 'Enlaces a fuentes externas en el home', min: 3,
    task: 'Citar fuentes externas de autoridad con enlaces desde el home' },
  { key: 'wordCount',      kind: 'count', label: 'Palabras en el home', min: 300,
    task: 'Ampliar el contenido del home con párrafos que respondan preguntas concretas' },
  { key: 'sitemap',        kind: 'bool', label: 'sitemap.xml',
    task: 'Publicar un sitemap.xml' },
  { key: 'hasOgImage',     kind: 'bool', label: 'Imagen Open Graph',
    task: 'Configurar la imagen Open Graph del home' },
  { key: 'hasRss',         kind: 'bool', label: 'Feed RSS',
    task: 'Publicar un feed RSS del blog' },
  { key: 'llmsTxt',        kind: 'bool', label: 'llms.txt', minor: true,
    task: 'Publicar un llms.txt (mejora menor: casi ningún crawler de IA lo lee)' },
]

// Una cantidad es ventaja solo si la diferencia se nota: al menos `min` de distancia y un
// 50% más. 12 contra 11 cifras no es "el competidor tiene más datos".
function countAdvantage(own, comp, min) {
  const a = Number(own) || 0
  const b = Number(comp) || 0
  if (b - a >= min && b >= a * 1.5) return 'competitor'
  if (a - b >= min && a >= b * 1.5) return 'own'
  return null
}

function boolAdvantage(ownGood, compGood) {
  if (ownGood === compGood) return null
  return compGood ? 'competitor' : 'own'
}

function compareRow(def, own, comp) {
  const ov = own[def.key]
  const cv = comp[def.key]
  let advantage = null
  let ownValue = ov
  let compValue = cv
  if (def.kind === 'bool')    advantage = boolAdvantage(!!ov, !!cv)
  if (def.kind === 'boolBad') { ownValue = !ov; compValue = !cv; advantage = boolAdvantage(!ov, !cv) }
  if (def.kind === 'count')   advantage = countAdvantage(ov, cv, def.min)
  if (def.kind === 'bots') {
    const ob = Array.isArray(ov) ? ov : []
    const cb = Array.isArray(cv) ? cv : []
    ownValue = ob.length === 0
    compValue = cb.length === 0
    advantage = boolAdvantage(ownValue, compValue)
  }
  return {
    key: def.key,
    label: def.label,
    kind: def.kind === 'count' ? 'count' : 'bool',
    own: ownValue ?? null,
    competitor: compValue ?? null,
    advantage,
    minor: !!def.minor,
    // El detalle que hace accionable la fila de bots: cuáles están bloqueados.
    ...(def.kind === 'bots' ? { ownDetail: ov ?? [], competitorDetail: cv ?? [] } : {}),
    ...(advantage === 'competitor' ? { task: def.task } : {}),
  }
}

/**
 * Compara dos juegos de señales. `own` puede ser null (no se pudo leer el sitio propio):
 * en ese caso no hay filas, solo las señales del competidor.
 */
function compareSignals(own, comp) {
  if (!comp) return { rows: [], schemaTypes: null, summary: null }
  if (!own)  return { rows: [], schemaTypes: { both: [], onlyOwn: [], onlyCompetitor: comp.schemaTypes ?? [] }, summary: null }

  const rows = SIGNALS
    .filter(def => !def.since || (def.key in own && def.key in comp))
    .map(def => compareRow(def, own, comp))

  const ownTypes  = new Set(own.schemaTypes ?? [])
  const compTypes = new Set(comp.schemaTypes ?? [])
  const schemaTypes = {
    both:           [...ownTypes].filter(t => compTypes.has(t)).sort(),
    onlyOwn:        [...ownTypes].filter(t => !compTypes.has(t)).sort(),
    onlyCompetitor: [...compTypes].filter(t => !ownTypes.has(t)).sort(),
  }

  return {
    rows,
    schemaTypes,
    summary: {
      competitorAhead: rows.filter(r => r.advantage === 'competitor' && !r.minor).length,
      ownAhead:        rows.filter(r => r.advantage === 'own' && !r.minor).length,
    },
  }
}

const COMPONENT_KEYS = ['citability', 'brandAuthority', 'eeat', 'technical', 'schema', 'platforms']

/** Score y componentes lado a lado, con la diferencia (competidor − propio). */
function compareScores(own, comp) {
  const delta = (a, b) => (a == null || b == null ? null : b - a)
  return {
    score: { own: own?.score ?? null, competitor: comp?.score ?? null, delta: delta(own?.score, comp?.score) },
    components: COMPONENT_KEYS.map(key => ({
      key,
      own: own?.[key] ?? null,
      competitor: comp?.[key] ?? null,
      delta: delta(own?.[key], comp?.[key]),
    })),
  }
}

module.exports = { compareSignals, compareScores, countAdvantage, SIGNALS, COMPONENT_KEYS }
