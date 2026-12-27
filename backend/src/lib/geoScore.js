// Score GEO: suma ponderada de los 6 componentes, calculada acá y no por la IA.
//
// Antes el prompt le daba la fórmula y se guardaba el número que devolvía: en las
// auditorías #507 y #508 del proyecto 2 guardó 58 y 54 cuando la cuenta daba 55 y 52.
// Los componentes los sigue puntuando la IA (con la rúbrica fija de buildPrompt y
// temperatura 0), así que esto elimina el error de cuenta, no toda la variación.

const COMPONENT_WEIGHTS = {
  citability:     0.25,
  brandAuthority: 0.20,
  eeat:           0.20,
  technical:      0.15,
  schema:         0.10,
  platforms:      0.10,
}

// v1 = original; v2 = reponderada 2026; v3 = score calculado en código, rúbrica por puntos
// y señales de fechas/autoría/reseñas corregidas; v4 = la IA lee el contenido casi completo
// (antes, los primeros 4.000 caracteres) y recibe FAQ, fuentes oficiales y la entidad
// consolidada como hechos. Los scores de versiones distintas no son
// comparables: un salto entre una y otra no implica un cambio del sitio.
const METHODOLOGY_VERSION = 4

/** Los 6 componentes como enteros 0-100. Lanza si falta alguno o no es un número. */
function normalizeComponents(components) {
  const out = {}
  for (const key of Object.keys(COMPONENT_WEIGHTS)) {
    const raw = components?.[key]
    const n = raw === null || raw === undefined || raw === '' ? NaN : Number(raw)
    if (!Number.isFinite(n)) throw new Error(`La IA no devolvió un puntaje válido para "${key}". Probá analizar de nuevo.`)
    out[key] = Math.min(100, Math.max(0, Math.round(n)))
  }
  return out
}

function computeGeoScore(components) {
  const c = normalizeComponents(components)
  // toFixed antes de redondear: la suma en punto flotante de un x,5 exacto puede dar x,4999…
  const sum = Object.entries(COMPONENT_WEIGHTS).reduce((acc, [key, w]) => acc + c[key] * w, 0)
  return Math.round(Number(sum.toFixed(6)))
}

module.exports = { COMPONENT_WEIGHTS, METHODOLOGY_VERSION, normalizeComponents, computeGeoScore }
