// Cruce entre los conflictos detectados en Search Console y el estado REAL de sus URLs.
//
// ── El problema ──────────────────────────────────────────────────────────────
// El análisis mira 30/90/180 días hacia atrás, así que una URL redirigida hace 40 días
// sigue produciendo el conflicto con datos de antes del arreglo. Hasta ahora el sistema
// la recomendaba igual: pedía diferenciar intención, enlazar y eventualmente redirigir
// una URL que ya redirigía. Pedir la página es la única forma de saberlo.
//
// ── Qué NO se hace ───────────────────────────────────────────────────────────
// No se borra nada. Igual que con las resoluciones manuales, el reporte guarda TODOS los
// conflictos detectados y el filtrado se aplica EN LECTURA: así un chequeo que se
// equivocó (un 503 momentáneo, un bloqueo al bot) no esconde un conflicto para siempre, y
// lo que se descartó queda a la vista con el motivo.
//
// Lógica pura: el fetch vive en lib/urlLiveCheck.js y la orquestación en
// services/cannibalization.service.js.

const { liveVerdict } = require('./urlLiveCheck')
const { buildRecommendation, normalizeUrlForCompare } = require('./cannibalAnalysis')

/**
 * Anota cada URL de cada conflicto con lo que respondió en vivo, y marca el conflicto
 * completo como `liveFixed` cuando quedan menos de 2 URLs realmente compitiendo.
 *
 * @param {Array}  conflicts — salida de groupConflicts
 * @param {Map}    checks    — url → resultado de checkUrlLive
 * @returns {Array} los mismos conflictos, con `urls[].live` y `live` a nivel conflicto
 */
function annotateConflictsWithLive(conflicts = [], checks = new Map(), { brandTerms = [] } = {}) {
  return conflicts.map(conflict => {
    const urls = conflict.urls ?? []
    const checked = urls.filter(u => checks.has(u.url))
    if (checked.length === 0) return conflict

    const annotated = urls.map(u => {
      const check = checks.get(u.url)
      if (!check) return u
      const verdict = liveVerdict(check, { otherUrls: urls.filter(o => o.url !== u.url).map(o => o.url) })
      return {
        ...u,
        live: {
          state:  verdict.state,
          fixed:  verdict.fixed,
          note:   verdict.note ?? null,
          target: verdict.target ?? null,
          status: check.status ?? null,
          // El canonical tal cual lo declara la página (null si no declara ninguno). El
          // veredicto ya lo usa — `canonical_to_other` no compite —, pero sin el dato
          // crudo no se podía ver hacia dónde apunta una página que sí sigue compitiendo.
          canonical: check.canonical ?? null,
        },
      }
    })

    // Una URL que redirige, que ya no existe o que está noindex no compite por nada.
    const stillCompeting = annotated.filter(u => !u.live?.fixed)

    let live = null
    if (stillCompeting.length < 2) {
      const reasons = annotated.filter(u => u.live?.fixed).map(u => `${u.url}: ${u.live.note}`)
      live = {
        fixed: true,
        reason: reasons.length
          ? `Ya está resuelto en el sitio — ${reasons.join(' · ')}. Sigue apareciendo en el reporte porque Search Console mira días anteriores al arreglo.`
          : 'Ya no hay dos URLs compitiendo por esta búsqueda.',
      }
    }

    return reconcileRecommendation({ ...conflict, urls: annotated, ...(live ? { live } : {}) }, { brandTerms })
  })
}

/**
 * Vuelve a armar la recomendación de un conflicto con lo que se sabe en vivo.
 *
 * La recomendación nace en groupConflicts, solo con datos de Search Console y ANTES de
 * pedir una sola página. El chequeo en vivo anotaba cada URL pero dejaba los pasos como
 * estaban, así que el reporte decía en la misma pantalla "esta URL ya da 301" y "como
 * último recurso: aplicar 301 de esta URL" (casos reportados: tres conflictos de
 * aeropuerto y "mdz rent a car", sobre URLs que redirigían hacía semanas). Ahora:
 *   - la URL principal se elige SOLO entre las que siguen vivas: proponer consolidar
 *     hacia una que redirige es mandar a romper el arreglo (antes solo se avisaba);
 *   - los pasos se arman sobre las vivas, y las ya resueltas se nombran aparte, con el
 *     motivo, como lo que son: nada que hacer, esperar a Search Console.
 *
 * Las impresiones de una URL redirigida NO se suman a su destino: son de la URL vieja,
 * en su posición y de antes del arreglo. Pasárselas al destino sería un dato que
 * Search Console nunca midió.
 *
 * Pura e idempotente: se aplica en el run y también EN LECTURA (getReport), así los
 * reportes guardados antes de este cambio se corrigen sin re-correr el análisis.
 */
function reconcileRecommendation(conflict, { brandTerms = [] } = {}) {
  const urls = conflict.urls ?? []
  const fixed = urls.filter(u => u.live?.fixed)
  if (fixed.length === 0) return conflict

  const alive = urls.filter(u => !u.live?.fixed)
  // Conflicto ya resuelto en el sitio (queda una sola viva, o ninguna): no hay nada que
  // hacer. Antes se devolvía tal cual y seguía mostrando los pasos de groupConflicts —
  // "como último recurso: aplicar 301 de <la URL que ya redirige>" y una principal que
  // ya no existe (QA del reporte #34: "mendoza en auto", "alquiler de autos mendoza
  // aeropuerto").
  if (conflict.live?.fixed || alive.length < 2) return settledRecommendation(conflict, alive, fixed)

  // buildRecommendation trabaja con la forma de groupConflicts: países como mapa
  // { ARG: 120 }. En el conflicto guardado vienen como top 3 [{code, impressions}].
  const asInput = alive.map(u => ({
    ...u,
    countries: Array.isArray(u.countries)
      ? Object.fromEntries(u.countries.map(c => [c.code, c.impressions]))
      : (u.countries ?? {}),
  }))
  const protectedSet = new Set(urls.filter(u => u.protected).map(u => normalizeUrlForCompare(u.url)))
  const rec = buildRecommendation(asInput, conflict.query, protectedSet, brandTerms)

  const previousMain = conflict.recommendation?.mainUrl
  const previousGone = fixed.find(u => u.url === previousMain)
  const mainUrlNote = previousGone && previousGone.url !== rec.mainUrl
    ? `La que se proponía antes (${previousGone.url}) ya no responde con contenido propio — ${previousGone.live.note ?? 'no compite'} —, así que se eligió entre las que siguen vivas.`
    // Reaplicado en lectura sobre un conflicto ya reconciliado, la principal anterior ya
    // es la viva: la nota se conserva en vez de perderse.
    : (conflict.recommendation?.mainUrlNote ?? null)
  const fixedStep = fixedUrlsStep(fixed)

  // Reportes guardados con la versión anterior traen `live.warning` ("la principal
  // sugerida redirige"): con la principal elegida entre las vivas ya no aplica.
  const { live: oldLive, ...base } = conflict
  const keepLive = oldLive && !(oldLive.warning && !oldLive.fixed)

  return {
    ...base,
    ...(keepLive ? { live: oldLive } : {}),
    recommendation: {
      ...rec,
      steps: [fixedStep, ...rec.steps],
      ...(mainUrlNote ? { mainUrlNote } : {}),
    },
  }
}

function fixedUrlsStep(fixed) {
  return `Ya resuelto en el sitio, no hace falta tocar${fixed.length > 1 ? 'las' : 'la'}: ${fixed.map(u => `${u.url} (${u.live.note ?? 'ya no compite'})`).join(' · ')}. Sus impresiones son de antes del arreglo y van a ir bajando a medida que Search Console se actualice.`
}

// La recomendación de un conflicto que el sitio ya resolvió: la principal es la que
// sigue viva (o, si no queda ninguna, hacia donde redirige la primera), y el único paso
// es esperar a Search Console. Idempotente.
function settledRecommendation(conflict, alive, fixed) {
  const target = alive[0]?.url ?? fixed.find(u => u.live?.target)?.live.target ?? conflict.recommendation?.mainUrl ?? null
  const { live: oldLive, ...base } = conflict
  const keepLive = oldLive && !(oldLive.warning && !oldLive.fixed)
  return {
    ...base,
    ...(keepLive ? { live: oldLive } : {}),
    recommendation: {
      ...(conflict.recommendation ?? {}),
      mainUrl: target,
      mainUrlReason: alive.length === 1 ? 'es la única que sigue viva' : 'es hacia donde redirige la que ya no está',
      steps: [
        fixedUrlsStep(fixed),
        'No queda nada por hacer en el sitio: el conflicto desaparece solo cuando Search Console deje de mostrar los datos de antes del arreglo.',
      ],
      protectedUrls: conflict.recommendation?.protectedUrls ?? [],
    },
  }
}

/**
 * Las URLs de un conflicto que siguen compitiendo: sin las que ya redirigen, no existen
 * o están noindex. Para contar ("N URLs compiten") y sumar impresiones en juego sin
 * incluir lo que ya se arregló.
 */
function competingUrls(conflict) {
  return (conflict?.urls ?? []).filter(u => !u.live?.fixed)
}

/**
 * Parte los conflictos en los que siguen pendientes y los que el sitio ya resolvió.
 * Se aplica EN LECTURA, igual que splitByResolution.
 */
function splitByLive(conflicts = []) {
  const pending = []
  const fixedLive = []
  for (const c of conflicts) {
    (c.live?.fixed ? fixedLive : pending).push(c)
  }
  return { pending, fixedLive }
}

/**
 * Las URLs de un conjunto de conflictos, las más severas primero y sin repetir — el orden
 * con el que se gasta el presupuesto de chequeos.
 */
function urlsToCheck(conflicts = [], limit = 40) {
  const out = []
  const seen = new Set()
  for (const c of conflicts) {
    for (const u of c.urls ?? []) {
      if (seen.has(u.url)) continue
      seen.add(u.url)
      out.push(u.url)
      if (out.length >= limit) return out
    }
  }
  return out
}

// Una página sirve para leer sus etiquetas hreflang si respondió 200 con contenido propio.
function usableForHreflang(check) {
  return !!check && !check.error && check.status === 200 && !check.noindex
}

// Ya no es una versión de su idioma: redirige, no existe o está noindex. Es una RESPUESTA
// (a diferencia de un timeout o un 5xx, que solo dicen que no se pudo saber).
function goneForHreflang(check) {
  if (!check || check.error) return false
  const { state } = liveVerdict(check)
  return state === 'gone' || state === 'noindex' || state.startsWith('redirect')
}

/**
 * Qué representa a cada idioma de un hallazgo: la primera candidata (por impresiones) que
 * responde con contenido propio. Las que redirigen / 404 / noindex se saltean y se anotan
 * en `excluded`; si TODAS las de un idioma están así, el idioma queda `gone`. Si alguna no
 * se pudo leer por una falla pasajera, se frena ahí: no se saltea lo que no se sabe.
 */
function pickHreflangPages(issue, checks) {
  const pages = []
  const excluded = []
  let goneLanguages = 0
  for (const u of issue.urls ?? []) {
    const candidates = u.candidates?.length ? u.candidates : [u.url]
    let chosen = null
    let gone = true
    for (const url of candidates) {
      const check = checks.get(url) ?? null
      if (usableForHreflang(check)) { chosen = { url, check }; gone = false; break }
      if (goneForHreflang(check)) {
        excluded.push({ url, language: u.language, reason: liveVerdict(check).note })
        continue
      }
      // sin chequear o falla pasajera: no se puede afirmar nada de este idioma
      chosen = { url, check }
      gone = false
      break
    }
    if (gone) { goneLanguages++; continue }
    pages.push({ url: chosen.url, language: u.language, check: chosen.check })
  }
  return { pages, excluded, goneLanguages }
}

/**
 * Las URLs que todavía hay que pedir para poder elegir la representante de cada idioma:
 * la primera candidata sin chequear de cada idioma cuyas anteriores ya resultaron
 * redirigidas / 404 / noindex. Así se piden de a una y solo cuando hace falta.
 */
function nextHreflangUrls(issues = [], checks = new Map()) {
  const out = new Set()
  for (const issue of issues) {
    for (const u of issue.urls ?? []) {
      const candidates = u.candidates?.length ? u.candidates : [u.url]
      for (const url of candidates) {
        const check = checks.get(url)
        if (!check) { out.add(url); break }
        if (!goneForHreflang(check)) break
      }
    }
  }
  return [...out]
}

/**
 * Verifica los hallazgos de hreflang contra las etiquetas reales de las páginas.
 *
 * El hallazgo se emitía sin haber pedido una sola página: decía "revisar el emparejamiento
 * hreflang" mirando solo datos de Search Console, y por eso marcaba problemas en sitios
 * donde las etiquetas estaban bien puestas. Ahora:
 *   - etiquetas correctas y recíprocas → NO es un hallazgo (sale de la lista, se cuenta
 *     aparte como "revisado y está bien")
 *   - etiquetas mal o faltantes → sigue siendo un hallazgo, con el detalle de qué falta
 *   - no se pudieron leer las páginas → se mantiene, marcado como error de lectura
 *     (`verified: false`, `readError: true`): no es un problema de hreflang
 *   - a un idioma ya no le queda ninguna URL viva (todas redirigen / 404 / noindex) → no
 *     hay dos versiones que emparejar: sale de la lista y se cuenta en `hreflangGoneCount`
 *
 * Cada idioma se representa con su primera URL VIVA, no con la de más impresiones a
 * secas: esa podía ser justo la que ya redirige, no se podía leer y el hallazgo quedaba
 * "sin verificar" (reporte #23 del proyecto 2, con /alquiler-de-auto-en-aeropuerto/).
 *
 * @param {Array} issues — salida de groupConflicts.hreflangIssues
 * @param {Map}   checks — url → resultado de checkUrlLive
 * @param {Function} verdictFn — inyectable para test (default: hreflangVerdict)
 */
function verifyHreflangIssues(issues = [], checks = new Map(), verdictFn = require('./urlLiveCheck').hreflangVerdict) {
  const confirmed = []
  let okCount = 0
  let goneCount = 0

  for (const issue of issues) {
    const { pages, excluded, goneLanguages } = pickHreflangPages(issue, checks)

    if (goneLanguages > 0 && pages.length < 2) { goneCount++; continue }

    const verdict = verdictFn(pages)

    if (verdict.checked && verdict.ok) { okCount++; continue }

    // La URL que se muestra por idioma es la que se comparó de verdad.
    const shown = new Map(pages.map(p => [p.language, p.url]))
    const urls = (issue.urls ?? [])
      .filter(u => shown.has(u.language))
      .map(u => ({ ...u, url: shown.get(u.language) }))

    confirmed.push({
      ...issue,
      urls,
      verified: verdict.checked,
      readError: !verdict.checked,
      problems: verdict.problems ?? [],
      // `notes` son observaciones que NO son errores (ej. declara el idioma pero hacia
      // otra URL: no son par de traducción) y `skipped`, las páginas que no se le exigen
      // porque canonicalizan a otra. Van aparte a propósito: meterlas entre los problemas
      // fue el falso positivo reportado. `excluded`, las que no se tomaron como versión de
      // su idioma porque ya redirigen / no existen / están noindex.
      notes:    verdict.notes ?? [],
      skipped:  verdict.skipped ?? [],
      excluded,
      suggestion: verdict.checked
        ? `Las etiquetas hreflang de estas URLs tienen problemas reales: ${(verdict.problems ?? []).map(p => `${p.url} → ${p.detail}`).join(' · ')}`
        : `Error de lectura, no un problema de hreflang: ${verdict.note ?? 'no se pudieron leer las etiquetas de estas páginas en vivo'} (se reintentó una vez). Revisalas a mano antes de tocar nada.`,
    })
  }

  return { hreflangIssues: confirmed, hreflangOkCount: okCount, hreflangGoneCount: goneCount }
}

module.exports = {
  annotateConflictsWithLive, reconcileRecommendation, competingUrls, splitByLive, urlsToCheck,
  verifyHreflangIssues, nextHreflangUrls, pickHreflangPages,
}
