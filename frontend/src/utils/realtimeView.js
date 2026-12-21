// Lógica pura de la página Actividad (pages/RealTime.jsx), aparte para poder testearla.
//
// `agents` es la lista que devuelve GET /realtime (`realtime.controller.js`): una fila por
// agente (o por dueño, si la tarea se delegó a "cualquiera de mis agentes" y todavía no
// la tomó ninguno), con `currentTasks` = lo que tiene EN CURSO ahora.

export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

export const isWorkingAgent = row => (row.currentTasks?.length ?? 0) > 0

// Nombre visible de una fila de agente. Sin agente tomado se nombra por el dueño.
export function agentRowName(row) {
  if (row.agent) return row.agent.label || `Agente #${row.agent.id}`
  return `Agentes de ${(row.owner?.name ?? '').split(' ')[0]}`.trim()
}

// Trabajando arriba (tarjeta completa) y en reposo abajo (lista compacta). Respeta el
// orden que ya trae del backend dentro de cada grupo.
export function splitAgents(rows) {
  const working = []
  const idle = []
  for (const r of rows) (isWorkingAgent(r) ? working : idle).push(r)
  return { working, idle }
}

// Agentes trabajando ahora, agrupados por el id de su dueño: son los chips de la tarjeta
// de cada persona ("Sus agentes: …").
export function workingAgentsByOwner(rows) {
  const map = new Map()
  for (const r of rows) {
    if (!isWorkingAgent(r) || r.owner?.id == null) continue
    if (!map.has(r.owner.id)) map.set(r.owner.id, [])
    map.get(r.owner.id).push(r)
  }
  return map
}

// Si todos los agentes son de la misma persona, el "de X" se dice una sola vez en el
// título de la sección en vez de repetirse en cada tarjeta.
export function sharedOwner(rows) {
  if (rows.length === 0) return null
  const first = rows[0].owner
  if (first?.id == null) return null
  return rows.every(r => r.owner?.id === first.id) ? first : null
}

// "09:39" en hora local del navegador.
export function fmtClock(iso) {
  if (!iso) return ''
  return new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false })
}
