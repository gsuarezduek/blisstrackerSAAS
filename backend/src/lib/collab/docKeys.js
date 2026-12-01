// Nombres de los documentos colaborativos (docKeys): el parseo y los que dependen
// del workspace. Módulo aparte, sin dependencias, para poder usarlo y testearlo
// sin cargar el stack de tiptap/Yjs (docPersistence.js).

// "<tipo>:<id>" → { kind, rawId } (rawId es todo lo que sigue al primer ":").
function parseDocKey(docKey) {
  const idx = typeof docKey === 'string' ? docKey.indexOf(':') : -1
  if (idx <= 0) return null
  const kind = docKey.slice(0, idx)
  const rawId = docKey.slice(idx + 1)
  if (!rawId) return null
  return { kind, rawId }
}

// Los docs de EOS se identifican por algo que se repite entre workspaces (la
// semana "2026-W48", el mes "2026-11"), y Hocuspocus guarda los documentos en
// memoria POR NOMBRE: con "eosMeeting:2026-W48" a secas, dos workspaces que
// abrían la L10 de la misma semana a la vez compartían el mismo Y.Doc — el
// segundo veía las notas del primero y lo que escribía se guardaba en la fila
// del otro. Por eso esos docKeys llevan el workspace: "eosMeeting:<ws>:<week>".
// Devuelve la clave propia del recurso si el workspace del docKey es `workspaceId`;
// null si no coincide o no tiene ese formato (un docKey viejo sin workspace).
function scopedKey(rawId, workspaceId) {
  const m = /^(\d+):(.+)$/.exec(String(rawId))
  if (!m || Number(m[1]) !== Number(workspaceId)) return null
  return m[2]
}

// docKeys de EOS para un workspace: los mismos que arma el frontend
// (TraccionMeetings.jsx / CurrentPeriodPanel.jsx).
const eosMeetingDocKey    = (workspaceId, week)   => `eosMeeting:${workspaceId}:${week}`
const scorecardNoteDocKey = (workspaceId, period) => `scorecardNote:${workspaceId}:${period}`

module.exports = { parseDocKey, scopedKey, eosMeetingDocKey, scorecardNoteDocKey }
