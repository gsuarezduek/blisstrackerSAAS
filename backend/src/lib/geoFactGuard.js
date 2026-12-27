// Red de seguridad DESPUÉS de la IA: datos duros del negocio que no salen de ninguna
// fuente se reemplazan por un placeholder.
//
// ── Por qué no alcanza con la regla del prompt ───────────────────────────────
// El prompt de la auditoría GEO ya recibe los datos del negocio (lib/businessFacts.js) y
// una regla explícita: lo que no esté ahí no se escribe, va un {{PLACEHOLDER}}. Igual, la
// auditoría #477 del proyecto 2 propuso escribir "horarios (7-22 h, 365 días), tiempo de
// entrega (10-15 min)": el horario real es 9 a 20 h y ese tiempo de entrega no figura en
// el sitio. Un modelo chico sigue las reglas casi siempre, y "casi siempre" con un dato
// que alguien copia al sitio del cliente no alcanza. Esto lo verifica con código.
//
// ── Qué mira y qué no ────────────────────────────────────────────────────────
// Solo patrones que son DATO DURO DEL NEGOCIO: horarios, duraciones, precios, cantidades
// junto a un sustantivo del negocio (reseñas, clientes, años, vehículos...) y promedios
// de estrellas. NO cualquier número: la auditoría usa números legítimos (puntajes,
// porcentajes de componentes, cantidad de páginas rastreadas, "12-18 meses" de frescura)
// y borrarlos la volvería ilegible.
//
// Un dato se conserva si aparece en las fuentes (texto completo de la página con su
// footer, briefs, NAP), comparando de forma laxa: sin espacios ni mayúsculas, "hs" =
// "h", "a"/"to"/"–" = "-". Ante la duda se reemplaza: un placeholder de más es un
// pendiente visible; un dato inventado es un error que alguien publica.

// Orden: de lo más específico a lo más general, para que un horario no lo agarre antes
// el patrón de duración.
const PATTERNS = [
  {
    placeholder: '{{HORARIO}}',
    // 9-20 h · 9 a 20 hs · 09:00–20:00 · 7-22h
    re: /\b\d{1,2}(?:[:.]\d{2})?\s*(?:hs?|hrs?|horas)?\s*(?:-|–|—|a|to|al)\s*\d{1,2}(?:[:.]\d{2})?\s*(?:hs?\b|hrs?\b|horas\b|h\b)|\b\d{1,2}[:.]\d{2}\s*(?:-|–|—|a|to)\s*\d{1,2}[:.]\d{2}\b/gi,
  },
  {
    placeholder: '{{HORARIO}}',
    // 7 a.m. a 10 p.m. · 9am-8pm · 10 p.m. — la auditoría #507 esquivó el patrón de
    // arriba escribiendo el horario así
    re: /\b\d{1,2}(?:[:.]\d{2})?\s*(?:a\.?\s?m\.?|p\.?\s?m\.?)(?![a-z])(?:\s*(?:-|–|—|a|to|al)\s*\d{1,2}(?:[:.]\d{2})?\s*(?:a\.?\s?m\.?|p\.?\s?m\.?)(?![a-z]))?/gi,
  },
  {
    placeholder: '{{HORARIO}}',
    re: /\b24\s*[\/x]\s*7(?:\s*\/\s*365)?\b|\b365\s*d[ií]as\b|\b24\s*(?:hs?|horas)\b/gi,
  },
  {
    placeholder: '{{TIEMPO}}',
    // 10-15 min · 30 minutos · en 2 horas · 48 hs
    re: /\b\d+(?:\s*(?:-|–|—|a|to)\s*\d+)?\s*(?:min\b|minutos\b|minutes\b|mins\b|segundos\b|seconds\b|horas\b|hours\b|hs\b|hrs\b|d[ií]as\s+h[aá]biles\b)/gi,
  },
  {
    placeholder: '{{PRECIO}}',
    re: /(?:US\$|U\$S|USD|ARS|\$|€|EUR)\s?\d[\d.,]*(?:\s?(?:mil|k))?|\b\d[\d.,]*\s?(?:USD|ARS|EUR|d[oó]lares|pesos|euros)\b/gi,
  },
  {
    placeholder: '{{PROMEDIO_DE_RESEÑAS}}',
    re: /\b\d[.,]\d\s*(?:\/\s*5|estrellas|stars|de\s+5)\b/gi,
  },
  {
    placeholder: '{{CANTIDAD}}',
    // El sustantivo va capturado para conservarlo: "{{CANTIDAD}} años", no "{{CANTIDAD}}".
    re: /\b(?:m[aá]s\s+de\s+|over\s+|\+\s?)?\d[\d.,]*\+?\s*(reseñas|resenas|opiniones|reviews|valoraciones|clientes|customers|clients|años|anos|years|vehículos|vehiculos|autos|cars|vehicles|sucursales|oficinas|empleados|employees|alquileres|rentals|viajeros|pasajeros)\b/gi,
  },
]

function looseNormalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\b(?:hs|hrs|hr|horas)\b/g, 'h')
    .replace(/\s+(?:a|al|to)\s+/g, '-')
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, '')
}

// "Operando desde 2003", "fundada en 2009", foundingDate: 2003.
function findFoundingYears(text) {
  const re = /(?:\bdesde|\bsince|\bfundad[oa]s? en|\bfounded in|foundingdate)\b\D{0,20}((?:19|20)\d{2})\b/gi
  return [...String(text ?? '').matchAll(re)].map(m => Number(m[1]))
}

// "20+ años" no está escrito en un sitio que dice "desde 2003", pero se deduce de ahí: no
// es un dato inventado (#511). Redondeado para abajo vale ("más de 20"); exacto, con un
// año de margen porque no se sabe el mes.
function matchesFoundingYear(match, foundingYears, now = new Date()) {
  if (!/(?:años|anos|years)$/i.test(match)) return false
  const n = Number(match.match(/\d+/)[0])
  const atLeast = /\+|m[aá]s\s+de|over/i.test(match)
  return foundingYears.some(y => {
    const age = now.getFullYear() - y
    return atLeast ? n <= age && n >= age - 10 : Math.abs(age - n) <= 1
  })
}

// "datos de los últimos 1-2 años", "en los últimos 2 años": una ventana de tiempo de la
// metodología, no la antigüedad del negocio. Sin esto salía "últimos 1-[cantidad a
// confirmar] años" (#512 y #513). `before` es el texto anterior a la coincidencia.
function isRecencyWindow(match, before) {
  return /(?:años|anos|years)$/i.test(match)
    && /(?:[uú]ltim[oa]s|pr[oó]xim[oa]s|last|past)\s+(?:\d+\s*(?:-|–|—|a|o|to)\s*)?$/i.test(before)
}

/**
 * Los {{PLACEHOLDER}} son la marca interna de "este dato lo completa una persona". En el
 * texto que lee el equipo parecían un error de plantilla (#511): se escriben en castellano.
 * NO se restaura el dato original: se sacó justamente por no tener fuente.
 */
function humanizePlaceholders(text) {
  if (typeof text !== 'string') return text
  return text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, name) =>
    `[${name.replace(/_+/g, ' ').toLowerCase()} a confirmar]`)
}

/**
 * Reemplaza en `text` los datos duros que no aparecen en `sourceIndex`.
 * @returns {{ text: string, replaced: Array<{ original: string, placeholder: string }> }}
 */
function scrubText(text, sourceIndex, foundingYears = []) {
  if (typeof text !== 'string' || !text) return { text, replaced: [] }
  const replaced = []
  let out = text
  for (const { placeholder, re } of PATTERNS) {
    out = out.replace(re, (match, ...args) => {
      if (match.includes('{{')) return match
      if (sourceIndex.includes(looseNormalize(match))) return match
      if (matchesFoundingYear(match, foundingYears)) return match
      if (isRecencyWindow(match, args.at(-1).slice(0, args.at(-2)))) return match
      replaced.push({ original: match.trim(), placeholder })
      const noun = placeholder === '{{CANTIDAD}}' && typeof args[0] === 'string' ? ` ${args[0]}` : ''
      return placeholder + noun
    })
  }
  return { text: out, replaced }
}

/**
 * Aplica scrubText a los campos de texto de los hallazgos y señales negativas de una
 * auditoría GEO. Devuelve copias: no muta lo que recibe.
 *
 * @param {{ items?: Array, negativeSignals?: Array }} result — respuesta parseada de la IA
 * @param {string[]} sources — textos contra los que se valida (página completa, footer,
 *   bloque de datos del negocio...)
 */
function guardAuditFacts(result, sources = [], { dropItem = () => null, dropSignal = () => null } = {}) {
  const sourceText = sources.filter(Boolean).join(' \n ')
  const sourceIndex = looseNormalize(sourceText)
  const foundingYears = findFoundingYears(sourceText)
  const replaced = []
  const dropped = []
  const scrubObject = (obj, fields) => {
    if (!obj || typeof obj !== 'object') return obj
    const copy = { ...obj }
    for (const f of fields) {
      const r = scrubText(copy[f], sourceIndex, foundingYears)
      copy[f] = r.text
      replaced.push(...r.replaced)
    }
    return copy
  }
  // `dropItem(item)` devuelve el motivo para descartar un hallazgo entero (null = se
  // queda): para lo que la regla del prompt prohíbe y no tiene arreglo con un
  // placeholder — proponer un schema que no corresponde a la página, por ejemplo.
  const items = []
  for (const item of result?.items ?? []) {
    const reason = dropItem(item)
    if (reason) { dropped.push({ title: item?.title ?? null, reason }); continue }
    items.push(scrubObject(item, ['title', 'description', 'action', 'impact']))
  }
  const negativeSignals = []
  for (const signal of result?.negativeSignals ?? []) {
    const reason = dropSignal(signal)
    if (reason) { dropped.push({ title: signal?.title ?? null, reason }); continue }
    negativeSignals.push(scrubObject(signal, ['title', 'description']))
  }
  return {
    ...result,
    items,
    negativeSignals,
    replaced,
    dropped,
  }
}

module.exports = { guardAuditFacts, scrubText, looseNormalize, humanizePlaceholders, findFoundingYears, PATTERNS }
