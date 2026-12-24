// Qué hacer con una keyword trackeada que está cerca del top 3 — o nada.
//
// ── Lo que había ─────────────────────────────────────────────────────────────
// El plan de acción sumaba un ítem por cada keyword entre las posiciones 3,5 y 20:
// "Empujar '<kw>' a top 3 (hoy #X) — Mejorá el contenido y los enlaces internos de la
// página que rankea". Siempre el mismo texto, sin decir qué página ni qué cambiar, y
// también para búsquedas de marca (el caso reportado: siete ítems así en el proyecto 2,
// "mdz rent a car" incluida). Un consejo que vale para cualquier keyword no es una acción.
//
// ── Lo que hay ───────────────────────────────────────────────────────────────
// Solo se emite un ítem cuando los datos señalan algo concreto: **Google ya muestra la
// página pero casi nadie la elige** (CTR muy por debajo del habitual para esa posición).
// Ahí la acción es específica y barata — reescribir title y meta description de ESA URL —
// y el dato que la justifica va en el detalle. El resto no es tarea: la keyword sigue a la
// vista en la pestaña Keywords con su posición y su evolución.
//
// Se omiten además:
//   - las búsquedas de marca (lib/cannibalBrand.js): empujarlas no tiene sentido;
//   - las que tienen un conflicto de canibalización abierto: primero hay que decidir qué
//     página debe ganar, y eso ya es su propio ítem del plan.
//
// El título no lleva números a propósito: es la identidad del hallazgo para "Ignorar"
// (marketingPending.service.js) y antes incluía la posición, así que ignorarlo duraba
// hasta la siguiente actualización semanal.

const { isBrandQuery } = require('./cannibalBrand')

// CTR orgánico de referencia por posición (promedios de la industria, aproximados). No es
// una predicción para este sitio: se usa solo para detectar una diferencia GRANDE.
const EXPECTED_CTR = [null, 0.28, 0.15, 0.11, 0.08, 0.065, 0.05, 0.04, 0.032, 0.027, 0.024]
const PAGE_TWO_CTR = 0.01

// Con menos impresiones el CTR del mes es ruido: 1 clic de 40 ya es 2,5%.
const MIN_IMPRESSIONS = 100
// "Muy por debajo": menos de la mitad del habitual.
const LOW_CTR_RATIO = 0.5

function expectedCtr(position) {
  if (!position || position < 1) return null
  const p = Math.round(position)
  return p <= 10 ? EXPECTED_CTR[p] : p <= 20 ? PAGE_TWO_CTR : null
}

function pathOf(url) {
  try { return new URL(url).pathname || '/' } catch { return url }
}

const pct = n => `${(n * 100).toFixed(1).replace('.', ',')}%`

/**
 * @param {{query: string, position: number, impressions: number, clicks: number, ctr: number, topPage?: string|null, pageCount?: number|null}} r
 * @param {{brandTerms?: string[], cannibalQueries?: Set<string>}} ctx — `cannibalQueries` en minúscula
 * @returns {null | {title: string, detail: string, priority: 'high'|'medium'}}
 */
function keywordPushItem(r, { brandTerms = [], cannibalQueries = new Set() } = {}) {
  if (!r?.query) return null
  if (isBrandQuery(r.query, brandTerms)) return null
  if (cannibalQueries.has(r.query.toLowerCase())) return null
  if ((r.impressions || 0) < MIN_IMPRESSIONS) return null

  const expected = expectedCtr(r.position)
  if (!expected) return null
  const ctr = r.ctr ?? (r.impressions ? r.clicks / r.impressions : 0)
  if (ctr >= expected * LOW_CTR_RATIO) return null

  const where = r.topPage ? pathOf(r.topPage) : null
  const pos = r.position.toFixed(1).replace('.', ',')
  return {
    title: where
      ? `Reescribir title y meta description de ${where} para "${r.query}"`
      : `Reescribir title y meta description de la página que rankea "${r.query}"`,
    detail: [
      `Posición ${pos} con ${r.impressions} impresiones y ${r.clicks} clic${r.clicks === 1 ? '' : 's'} este mes: CTR ${pct(ctr)}, cuando en esa posición lo habitual ronda ${pct(expected)}.`,
      'Google ya la muestra; lo que falta es que la elijan. Que el title responda la búsqueda con sus palabras y que la descripción diga por qué entrar, con lo que el sitio realmente ofrece.',
      where ? null : 'La URL se completa en la próxima actualización semanal de rankings.',
      r.pageCount > 1 ? `Ojo: Search Console mostró ${r.pageCount} URLs del sitio para esta búsqueda; revisá Canibalización.` : null,
    ].filter(Boolean).join(' '),
    priority: r.position <= 10 ? 'high' : 'medium',
  }
}

module.exports = { keywordPushItem, expectedCtr, EXPECTED_CTR, MIN_IMPRESSIONS, LOW_CTR_RATIO }
