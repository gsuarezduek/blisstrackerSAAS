import { matchesAnyField, matchesSearch } from '../utils/textSearch'

// Carpetas de agentes (Preferencias → Agentes IA). Lógica pura de la pantalla, aparte
// para poder testearla sin montar nada. El backend es la fuente de verdad de qué pasa
// con el equipo de los proyectos (ver "Carpetas de agentes" en docs/claude/agentes-ia.md).

// Vinculada, la carpeta se ve con el nombre del proyecto en vivo; si no, con el suyo.
export function folderDisplayName(folder) {
  return folder?.project?.name || folder?.name || ''
}

// "Dormido": sin uso hace más de 30 días (o creado hace más de 30 y nunca conectado).
// Es una marca para la limpieza, no un estado: el agente sigue andando igual.
export const DORMANT_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000

export function isDormant(token, now = Date.now()) {
  if (!token || token.revokedAt) return false
  const ref = token.lastUsedAt || token.createdAt
  if (!ref) return false
  return now - new Date(ref).getTime() > DORMANT_DAYS * DAY_MS
}

function matchesAgent(token, query) {
  if (!query?.trim()) return true
  return matchesAnyField([token.label, token.description], query)
}

/**
 * Arma las secciones de la pantalla.
 * - `sections`: carpetas activas en su orden, y "Sin carpeta" al final (folder: null).
 * - `archived`: carpetas archivadas con sus agentes (detrás de un toggle).
 * - `revoked`: los revocados, fuera de las carpetas, como siempre.
 * Con búsqueda, solo quedan las secciones con algún agente que coincida; sin búsqueda
 * se muestran también las carpetas vacías (para poder mover agentes ahí).
 */
export function groupAgents({ tokens, folders, query = '', dormantOnly = false, now = Date.now() }) {
  // "Solo dormidos" filtra como una búsqueda: quedan solo las secciones con alguno.
  const searching = !!query.trim() || dormantOnly
  const live = tokens.filter(t => !t.revokedAt && (!dormantOnly || isDormant(t, now)))
  const revoked = dormantOnly ? [] : tokens.filter(t => t.revokedAt).filter(t => matchesAgent(t, query))

  const active = folders.filter(f => !f.archivedAt)
  const archivedFolders = folders.filter(f => f.archivedAt)
  const activeIds = new Set(active.map(f => f.id))
  const archivedIds = new Set(archivedFolders.map(f => f.id))

  const inFolder = id => live.filter(t => t.folderId === id && matchesAgent(t, query))
  // Un folderId que no está en la lista (carpeta borrada entre una carga y otra) cuenta
  // como "Sin carpeta", para que el agente no desaparezca de la pantalla.
  const loose = live.filter(t => (t.folderId == null || (!activeIds.has(t.folderId) && !archivedIds.has(t.folderId)))
    && matchesAgent(t, query))

  const keep = s => !searching || s.agents.length > 0
  const sections = [
    ...active.map(f => ({ key: `f${f.id}`, folder: f, agents: inFolder(f.id) })),
    { key: 'none', folder: null, agents: loose },
  ].filter(keep)
  const archived = archivedFolders.map(f => ({ key: `f${f.id}`, folder: f, agents: inFolder(f.id) })).filter(keep)

  return { sections, archived, revoked }
}

/**
 * Proyectos que se pueden vincular a una carpeta: activos, visibles, donde soy del
 * equipo (todos, si soy admin) y que no tengan ya otra carpeta mía activa vinculada.
 * Misma regla que valida el backend al vincular.
 */
export function linkableProjects({ projects, folders, userId, isAdmin, query = '', excludeFolderId = null }) {
  const taken = new Set(folders
    .filter(f => !f.archivedAt && f.projectId && f.id !== excludeFolderId)
    .map(f => f.projectId))
  return projects
    .filter(p => p.active !== false && !p.locked)
    .filter(p => isAdmin || (p.members ?? []).some(pm => (pm.user?.id ?? pm.userId) === userId))
    .filter(p => !taken.has(p.id))
    .filter(p => !query.trim() || matchesSearch(p.name, query))
}

/** Texto del diálogo de borrar/archivar/desvincular: cuántos dejan qué equipo. */
export function teamExitWarning(folder) {
  const n = folder?.viaFolderCount ?? 0
  if (!folder?.projectId || folder?.archivedAt || n === 0) return ''
  const nombre = folderDisplayName(folder)
  return n === 1
    ? `1 agente deja el equipo de «${nombre}» (el que sumó esta carpeta).`
    : `${n} agentes dejan el equipo de «${nombre}» (los que sumó esta carpeta).`
}

// Plegado de las secciones, recordado en este navegador.
const COLLAPSED_KEY = 'agentFolders:collapsed'

export function loadCollapsed() {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '[]')
    return new Set(Array.isArray(raw) ? raw : [])
  } catch { return new Set() }
}

export function saveCollapsed(set) {
  try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...set])) } catch { /* sin storage */ }
}

/**
 * "Agentes del equipo que podés agregar": los compartibles de OTRAS personas que están
 * en algún proyecto donde yo soy del equipo. `roster` es /agents (shapeAgent ya deja
 * `shareUrl` en null si su dueño no lo comparte). Un proyecto privado del que no soy
 * parte llega `locked` y sin miembros, así que no cuenta: se respeta el enmascarado.
 * Cada agente trae `commonProjects`, los proyectos que compartimos.
 */
export function teamShareableAgents({ roster, projects, userId }) {
  const mine = new Map(projects
    .filter(p => !p.locked && (p.members ?? []).some(pm => (pm.user?.id ?? pm.userId) === userId))
    .map(p => [p.id, p]))
  return roster
    .filter(a => a.shareUrl && !a.isMine)
    .map(a => ({ ...a, commonProjects: (a.projects ?? []).filter(p => mine.has(p.id)) }))
    .filter(a => a.commonProjects.length > 0)
}
