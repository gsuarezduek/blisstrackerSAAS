// Coach GTD: sugerencias para reformular tareas vagas (modelo TaskRewriteSuggestion).
//
// Antes el insight diario devolvía `alertaGTD`, un párrafo suelto que se mostraba en el
// modal de crear tarea — hablaba de OTRAS tareas mientras la persona escribía una nueva,
// no se podía hacer nada con él y se repetía todo el día, así que nadie lo leía. Ahora la
// IA devuelve `tareasVagas: [{ id, sugerida }]` y cada sugerencia queda atada a su tarea:
// la tarjeta muestra "Reformular" y se resuelve en un clic.
//
// Solo se ofrecen a la IA las tareas abiertas de la persona que nunca tuvieron una
// sugerencia (taskId es único en la tabla): marcada una vez, aplicada o descartada, una
// tarea no vuelve a aparecer. En el contexto van con la marca `[id:N]` (rewriteTag) y la
// IA solo puede elegir entre esas; pickRewrites descarta todo lo demás.

const MAX_REWRITES = 2
const MAX_SUGGESTION_LEN = 200

const rewriteTag = id => ` [id:${id}]`

const normalize = s => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

/**
 * Valida lo que devolvió la IA contra las tareas elegibles.
 * @param raw        parsed.tareasVagas (cualquier cosa: la IA puede devolver basura)
 * @param eligible   Map<taskId, descripción actual>
 * @returns [{ taskId, original, suggestion }] — a lo sumo MAX_REWRITES, sin repetidas
 */
function pickRewrites(raw, eligible) {
  if (!Array.isArray(raw) || !(eligible instanceof Map) || eligible.size === 0) return []
  const out = []
  const seen = new Set()
  for (const item of raw) {
    if (out.length >= MAX_REWRITES) break
    const taskId = Number(item?.id)
    if (!Number.isInteger(taskId) || seen.has(taskId) || !eligible.has(taskId)) continue
    const suggestion = typeof item?.sugerida === 'string' ? item.sugerida.trim().replace(/\s+/g, ' ') : ''
    if (!suggestion || suggestion.length > MAX_SUGGESTION_LEN) continue
    const original = eligible.get(taskId)
    if (normalize(suggestion) === normalize(original)) continue
    seen.add(taskId)
    out.push({ taskId, original, suggestion })
  }
  return out
}

module.exports = { MAX_REWRITES, MAX_SUGGESTION_LEN, rewriteTag, pickRewrites }
