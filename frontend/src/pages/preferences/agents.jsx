import { useState, useEffect, useMemo } from 'react'
import api from '../../api/client'
import { useAuth } from '../../context/AuthContext'
import { invalidateMyAgents } from '../../hooks/useMyAgents'
import { WakeConfigCard } from '../../components/preferences/agentChannels'
import { AgentRow, TokenAlert, fmtDate } from '../../components/preferences/agentRow'
import { FolderNameInput, FolderHeader, MoveToDialog, DuplicateAgentDialog } from '../../components/preferences/agentFolders'
import {
  groupAgents, linkableProjects, folderDisplayName, teamExitWarning, loadCollapsed, saveCollapsed, teamShareableAgents,
  isDormant, DORMANT_DAYS,
} from '../../lib/agentFolders'
import useAgentRoster from '../../hooks/useAgentRoster'
import AgentAvatar from '../../components/ui/AgentAvatar'
import AgentShareActions from '../../components/AgentShareActions'
import AgentGuideCard from '../../components/preferences/AgentGuideCard'

const MCP_URL = `${import.meta.env.VITE_API_URL}/api/mcp`
const DRAG_TYPE = 'application/x-bliss-agent'

function CopyButton({ text }) {
  const [copied, setCopied] = useState(false)
  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch { /* clipboard no disponible */ }
  }
  return (
    <button onClick={handleCopy}
      className="flex-shrink-0 text-xs px-2.5 py-1 rounded-lg font-medium bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors">
      {copied ? 'Copiado ✓' : 'Copiar'}
    </button>
  )
}

// Preferencias → Agentes IA. Los agentes propios se ordenan en carpetas personales de
// un nivel; una carpeta vinculada a un proyecto suma sus agentes al equipo de ese
// proyecto (ver "Carpetas de agentes" en docs/claude/agentes-ia.md). Cada agente es una
// fila compacta que se despliega con su configuración.
export default function AgentsTab() {
  const { user: authUser } = useAuth()
  const [tokens,     setTokens]     = useState([])
  const [folders,    setFolders]    = useState([])
  const [projects,   setProjects]   = useState(null) // se piden al abrir el campo de carpeta
  const [loading,    setLoading]    = useState(true)
  const [error,      setError]      = useState('')
  const [query,      setQuery]      = useState('')
  const [revealed,   setRevealed]   = useState(null) // { token, label }

  const [createOpen,     setCreateOpen]     = useState(false)
  const [createLabel,    setCreateLabel]    = useState('')
  const [createFolderId, setCreateFolderId] = useState('')
  const [creating,       setCreating]       = useState(false)

  const [newFolderOpen,   setNewFolderOpen]   = useState(false)
  const [linkingFolderId, setLinkingFolderId] = useState(null)
  const [renamingId,      setRenamingId]      = useState(null)
  const [folderBusy,      setFolderBusy]      = useState(false)

  const [collapsed,    setCollapsed]    = useState(loadCollapsed)
  const [lastOpenedId, setLastOpenedId] = useState(null)
  const [expandedId,   setExpandedId]   = useState(null)
  const [moving,       setMoving]       = useState(null) // token
  const [busyId,       setBusyId]       = useState(null)
  const [savingId,     setSavingId]     = useState(null)
  const [deletingId,   setDeletingId]   = useState(null)
  const [dragOverKey,  setDragOverKey]  = useState(null)
  const [showRevoked,  setShowRevoked]  = useState(false)
  const [showArchived, setShowArchived] = useState(false)

  // Limpieza: filtro de dormidos y selección múltiple para revocar o mover varios.
  const [dormantOnly,   setDormantOnly]   = useState(false)
  const [selectMode,    setSelectMode]    = useState(false)
  const [selected,      setSelected]      = useState(() => new Set())
  const [bulkFolderId,  setBulkFolderId]  = useState('')
  const [bulkBusy,      setBulkBusy]      = useState(false)
  const [duplicating,   setDuplicating]   = useState(null) // token
  const [dupBusy,       setDupBusy]       = useState(false)

  function load() {
    return Promise.all([api.get('/mcp-tokens'), api.get('/agent-folders')])
      .then(([t, f]) => { setTokens(t.data); setFolders(f.data) })
      .catch(() => setError('No se pudieron cargar tus agentes.'))
      .finally(() => setLoading(false))
  }
  // Los proyectos se piden de entrada: los usan las sugerencias de carpeta y la lista de
  // agentes del equipo que se pueden agregar.
  useEffect(() => { load(); ensureProjects() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const { agents: roster } = useAgentRoster()
  const teamShared = useMemo(
    () => teamShareableAgents({ roster, projects: projects ?? [], userId: authUser?.id }),
    [roster, projects, authUser?.id],
  )

  function ensureProjects() {
    if (projects) return
    api.get('/projects').then(({ data }) => setProjects(data)).catch(() => setProjects([]))
  }

  const suggestFor = excludeFolderId => q => linkableProjects({
    projects: projects ?? [], folders, userId: authUser?.id, isAdmin: !!authUser?.isAdmin, query: q, excludeFolderId,
  })

  const dormantCount = tokens.filter(t => isDormant(t)).length
  // Si ya no quedan dormidos (se revocaron), el filtro se apaga solo: su botón desaparece.
  const onlyDormant = dormantOnly && dormantCount > 0
  const { sections, archived, revoked: revocados } = useMemo(
    () => groupAgents({ tokens, folders, query, dormantOnly: onlyDormant }), [tokens, folders, query, onlyDormant],
  )
  const activeFolders = folders.filter(f => !f.archivedAt)
  const searching = !!query.trim() || onlyDormant
  // Las acciones en bloque actúan solo sobre lo seleccionado que está a la vista: un
  // filtro o una búsqueda no dejan agentes "seleccionados a ciegas".
  const visibleIds = [...sections, ...(showArchived ? archived : [])].flatMap(sec => sec.agents.map(t => t.id))
  const selectedVisible = visibleIds.filter(id => selected.has(id))

  function fail(err, fallback) {
    setError(err.response?.data?.error || fallback)
  }

  // ─── Secciones ───────────────────────────────────────────────────────────────
  function toggleSection(key, folderId) {
    setCollapsed(prev => {
      const next = new Set(prev)
      if (next.has(key)) { next.delete(key); if (folderId) setLastOpenedId(folderId) } else next.add(key)
      saveCollapsed(next)
      return next
    })
  }

  // ─── Carpetas ────────────────────────────────────────────────────────────────
  async function folderCall(fn, fallback) {
    setFolderBusy(true)
    setError('')
    try { await fn(); await load(); return true }
    catch (err) { fail(err, fallback); return false }
    finally { setFolderBusy(false) }
  }

  async function createFolder(body) {
    const ok = await folderCall(() => api.post('/agent-folders', body), 'No se pudo crear la carpeta.')
    if (ok) setNewFolderOpen(false)
  }

  async function linkFolder(folder, project) {
    const ok = await folderCall(() => api.patch(`/agent-folders/${folder.id}`, { projectId: project.id }), 'No se pudo vincular la carpeta.')
    if (ok) setLinkingFolderId(null)
  }

  function unlinkFolder(folder) {
    const aviso = teamExitWarning(folder)
    if (aviso && !confirm(`¿Desvincular «${folderDisplayName(folder)}» del proyecto?\n\n${aviso}`)) return
    folderCall(() => api.patch(`/agent-folders/${folder.id}`, { projectId: null }), 'No se pudo desvincular.')
  }

  async function renameFolder(folder, name) {
    setRenamingId(null)
    if (name === folder.name) return
    await folderCall(() => api.patch(`/agent-folders/${folder.id}`, { name }), 'No se pudo renombrar.')
  }

  function archiveFolder(folder, archive) {
    const aviso = archive ? teamExitWarning(folder) : ''
    if (aviso && !confirm(`¿Archivar «${folderDisplayName(folder)}»?\n\n${aviso}`)) return
    folderCall(() => api.patch(`/agent-folders/${folder.id}`, { archived: archive }), 'No se pudo archivar.')
  }

  function deleteFolder(folder) {
    const n = folder.agentCount ?? 0
    const agentes = n === 0 ? 'No tiene agentes.' : `${n === 1 ? 'Su agente pasa' : `Sus ${n} agentes pasan`} a "Sin carpeta".`
    const aviso = teamExitWarning(folder)
    if (!confirm(`¿Eliminar la carpeta «${folderDisplayName(folder)}»?\n\n${agentes}${aviso ? `\n${aviso}` : ''}`)) return
    folderCall(() => api.delete(`/agent-folders/${folder.id}`), 'No se pudo eliminar la carpeta.')
  }

  function folderMenu(folder) {
    const items = []
    // Vinculada, se ve el nombre del proyecto: renombrarla no cambiaría nada visible.
    if (!folder.project && !folder.archivedAt) items.push({ label: 'Renombrar', onClick: () => setRenamingId(folder.id) })
    if (!folder.archivedAt) {
      items.push(folder.projectId
        ? { label: 'Desvincular proyecto', onClick: () => unlinkFolder(folder) }
        : { label: 'Vincular a un proyecto', onClick: () => { ensureProjects(); setLinkingFolderId(folder.id) } })
    }
    items.push(folder.archivedAt
      ? { label: 'Desarchivar', onClick: () => archiveFolder(folder, false) }
      : { label: 'Archivar', onClick: () => archiveFolder(folder, true) })
    items.push({ label: 'Eliminar', onClick: () => deleteFolder(folder), danger: true })
    return items
  }

  // ─── Agentes ─────────────────────────────────────────────────────────────────
  function openCreate() {
    const fallback = activeFolders.some(f => f.id === lastOpenedId) ? String(lastOpenedId) : ''
    setCreateFolderId(fallback)
    setCreateOpen(true)
  }

  async function handleCreate() {
    setCreating(true)
    setError('')
    try {
      const body = { label: createLabel.trim() }
      if (createFolderId) body.folderId = Number(createFolderId)
      const { data } = await api.post('/mcp-tokens', body)
      invalidateMyAgents()
      setRevealed({ token: data.token, label: data.label })
      setCreateLabel('')
      setCreateOpen(false)
      load()
    } catch (err) {
      fail(err, 'No se pudo generar el token.')
    } finally {
      setCreating(false)
    }
  }

  async function moveToken(token, folderId) {
    if ((token.folderId ?? null) === (folderId ?? null)) return
    setBusyId(token.id)
    setError('')
    try {
      await api.patch(`/mcp-tokens/${token.id}`, { folderId })
      setMoving(null)
      await load()
    } catch (err) {
      fail(err, 'No se pudo mover el agente.')
    } finally {
      setBusyId(null)
    }
  }

  async function handleRevoke(t) {
    if (!confirm('¿Revocar este token? El agente conectado con él dejará de funcionar de inmediato.')) return
    setBusyId(t.id)
    try {
      await api.patch(`/mcp-tokens/${t.id}/revoke`)
      invalidateMyAgents()
      load()
    } finally {
      setBusyId(null)
    }
  }

  // Rotar ≠ revocar: la credencial cambia pero el agente sigue siendo el mismo (mismo
  // nombre, mismos proyectos, mismo historial). Es la opción correcta para un token que
  // se filtró; revocar es para dar de baja al agente.
  async function handleRotate(t) {
    const nombre = t.label || 'este agente'
    if (!confirm(`¿Generar un token nuevo para «${nombre}»?\n\nEl token actual deja de funcionar de inmediato y vas a tener que pegar el nuevo en tu cliente MCP. El agente conserva su nombre, sus proyectos y su historial.`)) return
    setBusyId(t.id)
    setError('')
    try {
      const { data } = await api.post(`/agents/${t.id}/rotate`)
      setRevealed({ token: data.token, label: data.label })
      load()
    } catch (err) {
      fail(err, 'No se pudo rotar el token.')
    } finally {
      setBusyId(null)
    }
  }

  // Borrar la fila del agente. El trabajo que hizo NO se borra (las FKs son SetNull):
  // queda en el historial, en las métricas y en el informe al cliente, pero sin su
  // nombre. Por eso se avisa con el número exacto antes de preguntar.
  async function handleDelete(t) {
    const nombre = t.label || 'este agente'
    const n = t.historyCount ?? 0
    const aviso = n > 0
      ? `\n\nSu trabajo NO se borra: ${n} ${n === 1 ? 'registro' : 'registros'} (tareas y comentarios) quedan en el historial, pero van a aparecer como "Agente eliminado" en vez de con su nombre.`
      : '\n\nNo tiene nada cargado, así que no se pierde ningún dato.'
    if (!confirm(`¿Borrar «${nombre}» de la lista?${aviso}\n\nEsto no se puede deshacer.`)) return
    setDeletingId(t.id)
    setError('')
    try {
      await api.delete(`/mcp-tokens/${t.id}`)
      invalidateMyAgents()
      load()
    } catch (err) {
      fail(err, 'No se pudo borrar.')
    } finally {
      setDeletingId(null)
    }
  }

  async function handleReminderChange(id, workReminderMins) {
    setSavingId(id)
    try {
      const { data } = await api.patch(`/mcp-tokens/${id}`, { workReminderMins })
      setTokens(prev => prev.map(t => (t.id === id ? { ...t, workReminderMins: data.workReminderMins } : t)))
    } catch (err) {
      fail(err, 'No se pudo guardar el recordatorio.')
    } finally {
      setSavingId(null)
    }
  }

  // ─── Limpieza: selección múltiple ────────────────────────────────────────────
  function toggleSelected(id) {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  function exitSelect() {
    setSelectMode(false)
    setSelected(new Set())
    setBulkFolderId('')
  }

  async function bulkCall(fn, fallback) {
    setBulkBusy(true)
    setError('')
    try { await fn(); exitSelect(); await load() }
    catch (err) { fail(err, fallback) }
    finally { setBulkBusy(false) }
  }

  function bulkRevoke() {
    const n = selectedVisible.length
    if (!confirm(`¿Revocar ${n} ${n === 1 ? 'agente' : 'agentes'}? Dejan de funcionar de inmediato.`)) return
    bulkCall(async () => {
      await api.post('/mcp-tokens/bulk-revoke', { agentIds: selectedVisible })
      invalidateMyAgents()
    }, 'No se pudieron revocar.')
  }

  function bulkMove() {
    const folderId = bulkFolderId === 'none' ? null : Number(bulkFolderId)
    bulkCall(() => api.post('/mcp-tokens/bulk-move', { agentIds: selectedVisible, folderId }), 'No se pudieron mover.')
  }

  async function handleDuplicate({ label, folderId }) {
    setDupBusy(true)
    setError('')
    try {
      const { data } = await api.post(`/mcp-tokens/${duplicating.id}/duplicate`, { label, folderId })
      invalidateMyAgents()
      setDuplicating(null)
      setRevealed({ token: data.token, label: data.label })
      load()
    } catch (err) {
      fail(err, 'No se pudo duplicar el agente.')
    } finally {
      setDupBusy(false)
    }
  }

  // Arrastrar y soltar (solo computadora): cada sección activa es un destino. En el
  // celular el camino es "Mover a…" del menú de la fila.
  function dropProps(section) {
    if (section.folder?.archivedAt) return {}
    return {
      onDragOver: e => {
        if (!e.dataTransfer.types.includes(DRAG_TYPE)) return
        e.preventDefault()
        setDragOverKey(section.key)
      },
      onDragLeave: () => setDragOverKey(k => (k === section.key ? null : k)),
      onDrop: e => {
        setDragOverKey(null)
        const id = Number(e.dataTransfer.getData(DRAG_TYPE))
        const token = tokens.find(t => t.id === id)
        if (token) moveToken(token, section.folder?.id ?? null)
      },
    }
  }

  function renderSection(section) {
    const { folder, agents, key } = section
    const isCollapsed = !searching && collapsed.has(key)
    return (
      <div key={key} {...dropProps(section)}
        className={`rounded-xl px-2 transition-colors ${dragOverKey === key ? 'bg-primary-50 dark:bg-primary-900/20 ring-1 ring-primary-300' : ''}`}>
        <FolderHeader
          key={`${key}-${renamingId === folder?.id}`}
          folder={folder}
          count={agents.length}
          collapsed={isCollapsed}
          onToggle={() => toggleSection(key, folder?.id)}
          menuItems={folder ? folderMenu(folder) : []}
          renaming={!!folder && renamingId === folder.id}
          onRename={name => renameFolder(folder, name)}
          onCancelRename={() => setRenamingId(null)}
        />
        {folder && linkingFolderId === folder.id && (
          <div className="mb-2">
            <FolderNameInput
              linkOnly
              projects={suggestFor(folder.id)}
              busy={folderBusy}
              onPickProject={p => linkFolder(folder, p)}
              onCancel={() => setLinkingFolderId(null)}
            />
          </div>
        )}
        {!isCollapsed && (
          <div className="space-y-1.5 pb-2 pl-1">
            {agents.length === 0 ? (
              <p className="text-xs text-gray-400 dark:text-gray-500 py-1 pl-6">
                {folder ? 'Vacía. Mové agentes acá desde su menú "⋯" o arrastrándolos.' : 'Todos tus agentes están en alguna carpeta.'}
              </p>
            ) : agents.map(t => (
              <AgentRow
                key={t.id}
                token={t}
                expanded={expandedId === t.id}
                onToggle={() => setExpandedId(id => (id === t.id ? null : t.id))}
                onMove={() => setMoving(t)}
                onDuplicate={() => setDuplicating(t)}
                selectable={selectMode}
                selected={selected.has(t.id)}
                onSelect={() => toggleSelected(t.id)}
                dormant={isDormant(t)}
                onRotate={() => handleRotate(t)}
                onRevoke={() => handleRevoke(t)}
                onReminderChange={mins => handleReminderChange(t.id, mins)}
                onSaved={updated => setTokens(prev => prev.map(x => (x.id === updated.id ? { ...x, ...updated } : x)))}
                busy={busyId === t.id}
                savingReminder={savingId === t.id}
                draggable={!selectMode}
                onDragStart={e => { e.dataTransfer.setData(DRAG_TYPE, String(t.id)); e.dataTransfer.effectAllowed = 'move' }}
              />
            ))}
          </div>
        )}
      </div>
    )
  }

  const hasLive = tokens.some(t => !t.revokedAt)

  return (
    <>
      {/* Explicación + URL del servidor */}
      <div className="bg-white dark:bg-gray-800 rounded-2xl border dark:border-gray-700 p-6">
        <div className="flex items-center gap-2 mb-1">
          <h2 className="text-base font-semibold text-gray-900 dark:text-white">Conectar un asistente de IA</h2>
          <span className="text-xs bg-primary-100 dark:bg-primary-900/40 text-primary-600 dark:text-primary-400 rounded-full px-2 py-0.5 font-medium">MCP</span>
        </div>
        <p className="text-xs text-gray-400 dark:text-gray-500 mb-5 leading-relaxed">
          Conectá Grok (u otro asistente compatible con MCP) a tu cuenta para que pueda leer y crear información en BlissTracker en tu nombre — tareas, marketing, contenido, ventas — con exactamente los mismos permisos que ya tenés en la app.
        </p>
        <div className="flex items-center gap-2 bg-gray-50 dark:bg-gray-900/40 border dark:border-gray-700 rounded-xl px-3 py-2">
          <code className="flex-1 text-xs text-gray-700 dark:text-gray-300 truncate">{MCP_URL}</code>
          <CopyButton text={MCP_URL} />
        </div>
        <p className="text-xs text-gray-400 dark:text-gray-500 mt-3 leading-relaxed">
          En tu cliente de IA, agregá un conector remoto de tipo MCP con esta URL y, como autenticación, un token <strong className="text-gray-600 dark:text-gray-300">Bearer</strong> — generalo abajo.
        </p>
        {/* Es la pregunta que aparece sola la primera vez que alguien vuelve a esta
            pantalla buscando un token que ya pegó en otro lado. Mejor que la responda
            acá que dejarlo buscando un botón que no existe. */}
        <p className="text-xs text-gray-400 dark:text-gray-500 mt-2 leading-relaxed">
          <strong className="text-gray-600 dark:text-gray-300">¿Perdiste un token?</strong> No se puede volver a ver:
          guardamos solo un hash, nunca el valor. Usá <strong className="text-gray-600 dark:text-gray-300">Rotar token</strong> en
          el agente que corresponda — te da uno nuevo y el agente conserva su nombre, sus proyectos y su historial.
        </p>
      </div>

      {/* Lo que reciben los agentes (instrucciones + bliss_guide) */}
      <AgentGuideCard />

      {/* Agentes */}
      <div className="bg-white dark:bg-gray-800 rounded-2xl border dark:border-gray-700 p-4 sm:p-6">
        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-1">Tus agentes</h2>
        <p className="text-xs text-gray-400 dark:text-gray-500 mb-4">
          Cada token identifica a un asistente conectado con tu usuario. Ordenalos en carpetas: si vinculás una carpeta a
          un proyecto, los agentes que pongas ahí se suman a su equipo.
        </p>

        <div className="flex flex-wrap items-center gap-2 mb-3">
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Buscar por nombre o descripción"
            className="flex-1 min-w-[10rem] px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-xl bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
          />
          <button type="button" onClick={() => { ensureProjects(); setNewFolderOpen(o => !o); setCreateOpen(false) }}
            className="flex-shrink-0 text-sm font-medium rounded-xl px-3 py-2 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors">
            + Nueva carpeta
          </button>
          <button type="button" onClick={() => { createOpen ? setCreateOpen(false) : openCreate(); setNewFolderOpen(false) }}
            className="flex-shrink-0 bg-primary-600 hover:bg-primary-700 text-white text-sm font-medium rounded-xl px-3 py-2 transition-colors">
            + Generar token
          </button>
        </div>

        {(dormantCount > 0 || hasLive) && (
          <div className="flex flex-wrap items-center gap-2 mb-3 text-xs">
            {dormantCount > 0 && (
              <button type="button" aria-pressed={onlyDormant} onClick={() => setDormantOnly(!onlyDormant)}
                title={`Sin uso hace más de ${DORMANT_DAYS} días`}
                className={`rounded-full px-2.5 py-1 font-medium border transition-colors ${onlyDormant
                  ? 'bg-gray-700 text-white border-gray-700 dark:bg-gray-200 dark:text-gray-900'
                  : 'border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700'}`}>
                Dormidos · {dormantCount}
              </button>
            )}
            {hasLive && (
              <button type="button" onClick={() => (selectMode ? exitSelect() : setSelectMode(true))}
                className="rounded-full px-2.5 py-1 font-medium border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700">
                {selectMode ? 'Cancelar selección' : 'Seleccionar varios'}
              </button>
            )}
          </div>
        )}

        {selectMode && (
          <div className="sticky top-2 z-10 flex flex-wrap items-center gap-2 mb-3 rounded-xl border border-primary-200 dark:border-primary-800 bg-primary-50 dark:bg-primary-900/30 p-2 text-sm">
            <span className="font-medium text-gray-700 dark:text-gray-200">{selectedVisible.length} {selectedVisible.length === 1 ? 'seleccionado' : 'seleccionados'}</span>
            <button type="button" className="text-xs text-primary-700 dark:text-primary-400 hover:underline"
              onClick={() => setSelected(new Set(visibleIds))}>
              Todos los visibles
            </button>
            <span className="flex-1" />
            <select value={bulkFolderId} onChange={e => setBulkFolderId(e.target.value)} aria-label="Mover a"
              className="px-2 py-1.5 text-xs border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white max-w-[11rem]">
              <option value="">Mover a…</option>
              {activeFolders.map(f => <option key={f.id} value={f.id}>{folderDisplayName(f)}</option>)}
              <option value="none">Sin carpeta</option>
            </select>
            <button type="button" disabled={bulkBusy || !selectedVisible.length || !bulkFolderId} onClick={bulkMove}
              className="text-xs px-3 py-1.5 rounded-lg font-medium bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 disabled:opacity-50">
              Mover
            </button>
            <button type="button" disabled={bulkBusy || !selectedVisible.length} onClick={bulkRevoke}
              className="text-xs px-3 py-1.5 rounded-lg font-medium bg-red-600 hover:bg-red-700 text-white disabled:opacity-50">
              Revocar
            </button>
          </div>
        )}

        {newFolderOpen && (
          <div className="mb-3">
            <FolderNameInput
              projects={suggestFor(null)}
              busy={folderBusy}
              onPickProject={p => createFolder({ projectId: p.id })}
              onCreateNamed={name => createFolder({ name })}
              onCancel={() => setNewFolderOpen(false)}
            />
          </div>
        )}

        {createOpen && (
          <div className="flex flex-wrap items-center gap-2 mb-3 rounded-xl border border-gray-200 dark:border-gray-600 p-2">
            <input
              autoFocus
              type="text"
              value={createLabel}
              onChange={e => setCreateLabel(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !creating) handleCreate() }}
              placeholder="Nombre del agente (ej: SEO – Cliente X)"
              className="flex-1 min-w-[10rem] px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
            />
            <select
              value={createFolderId}
              onChange={e => setCreateFolderId(e.target.value)}
              aria-label="Carpeta"
              className="px-2 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white max-w-[12rem]"
            >
              <option value="">Sin carpeta</option>
              {activeFolders.map(f => <option key={f.id} value={f.id}>{folderDisplayName(f)}</option>)}
            </select>
            <button onClick={handleCreate} disabled={creating}
              className="flex-shrink-0 bg-primary-600 hover:bg-primary-700 disabled:opacity-50 text-white text-sm font-medium rounded-lg px-4 py-2 transition-colors">
              {creating ? 'Generando...' : 'Generar'}
            </button>
          </div>
        )}

        {error && <p className="text-sm text-red-500 mb-3" role="alert">{error}</p>}

        {loading ? (
          <p className="text-sm text-gray-400 dark:text-gray-500">Cargando...</p>
        ) : tokens.length === 0 && folders.length === 0 ? (
          <p className="text-sm text-gray-400 dark:text-gray-500">Todavía no generaste ningún token.</p>
        ) : (
          <div className="space-y-1">
            {!hasLive && !searching && (
              <p className="text-sm text-gray-400 dark:text-gray-500 mb-2">
                No tenés agentes activos. Generá un token arriba para conectar uno.
              </p>
            )}
            {searching && sections.length === 0 && archived.length === 0 && revocados.length === 0 && (
              <p className="text-sm text-gray-400 dark:text-gray-500">
                {query.trim() ? `Ningún agente coincide con «${query.trim()}».` : 'No hay agentes dormidos en las carpetas visibles.'}
              </p>
            )}

            {sections.map(renderSection)}

            {(archived.length > 0 || folders.some(f => f.archivedAt)) && (
              <div className="pt-1">
                <button type="button" onClick={() => setShowArchived(v => !v)}
                  className="text-xs text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 transition-colors">
                  {showArchived ? 'Ocultar' : 'Ver'} carpetas archivadas · {folders.filter(f => f.archivedAt).length}
                </button>
                {showArchived && <div className="mt-1 opacity-80">{archived.map(renderSection)}</div>}
              </div>
            )}

            {/* Los revocados van fuera de las carpetas, detrás de un toggle: son
                historial, no agentes del equipo, y con el tiempo son la mayoría. */}
            {revocados.length > 0 && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setShowRevoked(v => !v)}
                  className="text-xs text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
                >
                  {showRevoked ? 'Ocultar' : 'Ver'} revocados · {revocados.length}
                </button>
                {showRevoked && (
                  <div className="space-y-2 mt-2">
                    {revocados.map(t => (
                      <div key={t.id} className="py-2.5 px-3 rounded-lg bg-gray-50 dark:bg-gray-700/50 opacity-70">
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-gray-800 dark:text-gray-200 truncate">{t.label || '(sin nombre)'}</p>
                            <p className="text-xs text-gray-400 dark:text-gray-500">
                              Creado {fmtDate(t.createdAt)} · Revocado {fmtDate(t.revokedAt)}
                              {(t.historyCount ?? 0) > 0 && ` · ${t.historyCount} ${t.historyCount === 1 ? 'registro' : 'registros'} en el historial`}
                            </p>
                            <TokenAlert token={t} />
                          </div>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400">Revocado</span>
                            <button onClick={() => handleDelete(t)} disabled={deletingId === t.id}
                              title={(t.historyCount ?? 0) > 0
                                ? 'Lo saca de la lista. Su trabajo queda en el historial, pero sin su nombre.'
                                : 'Lo saca de la lista. No tiene nada cargado.'}
                              className="text-xs px-2.5 py-1 rounded-lg font-medium bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900/50 transition-colors disabled:opacity-50">
                              {deletingId === t.id ? '...' : 'Borrar'}
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Agentes que otras personas de mis proyectos marcaron como compartibles. */}
      <div className="bg-white dark:bg-gray-800 rounded-2xl border dark:border-gray-700 p-4 sm:p-6">
        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-1">Agentes del equipo que podés agregar</h2>
        <p className="text-xs text-gray-400 dark:text-gray-500 mb-3">
          Agentes que armaron tus compañeros de proyecto y marcaron como compartibles. "Agregar a mi cuenta" abre su
          link para que lo sumes a tu propio Grok.
        </p>
        {teamShared.length === 0 ? (
          <p className="text-sm text-gray-400 dark:text-gray-500">
            Cuando alguien de tus proyectos comparta un agente, va a aparecer acá.
          </p>
        ) : (
          <div className="space-y-1.5">
            {teamShared.map(a => (
              <div key={a.id} className="flex flex-wrap items-center gap-2.5 rounded-lg bg-gray-50 dark:bg-gray-700/50 px-3 py-2">
                <AgentAvatar agent={a} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-gray-800 dark:text-gray-200 truncate">{a.label || `Agente #${a.id}`}</p>
                  <p className="text-xs text-gray-400 dark:text-gray-500 truncate">
                    de {a.owner?.name ?? '—'} · {a.commonProjects.map(p => p.name).join(', ')}
                  </p>
                </div>
                <AgentShareActions agent={a} />
              </div>
            ))}
          </div>
        )}
      </div>

      <WakeConfigCard />

      {duplicating && (
        <DuplicateAgentDialog
          token={duplicating}
          folders={folders}
          busy={dupBusy}
          onSubmit={handleDuplicate}
          onClose={() => setDuplicating(null)}
        />
      )}

      {moving && (
        <MoveToDialog
          token={moving}
          folders={folders}
          busy={busyId === moving.id}
          onPick={folderId => moveToken(moving, folderId)}
          onClose={() => setMoving(null)}
        />
      )}

      {/* Modal: token revelado una sola vez */}
      {revealed && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-lg p-6">
            <h3 className="text-base font-semibold text-gray-900 dark:text-white mb-1">Token generado</h3>
            <p className="text-xs text-amber-600 dark:text-amber-400 mb-4">
              Copialo ahora — por seguridad, <strong className="font-semibold">no vas a poder volver a verlo</strong>:
              de este token guardamos solo un hash, así que ni nosotros podemos recuperarlo. Si lo perdés,
              usá "Rotar token" en la lista de abajo y te damos uno nuevo sin perder el agente.
            </p>
            <div className="flex items-center gap-2 bg-gray-50 dark:bg-gray-900/40 border dark:border-gray-700 rounded-xl px-3 py-2 mb-4">
              <code className="flex-1 text-xs text-gray-700 dark:text-gray-300 break-all">{revealed.token}</code>
              <CopyButton text={revealed.token} />
            </div>
            <div className="bg-gray-50 dark:bg-gray-900/40 rounded-xl p-4 text-xs text-gray-500 dark:text-gray-400 leading-relaxed space-y-1 mb-5">
              <p className="font-medium text-gray-700 dark:text-gray-300 mb-1">Cómo conectarlo en Grok:</p>
              <p>1. En grok.com/connectors (o Configuración → Plugins), elegí "Agregar conector personalizado".</p>
              <p>2. Pegá la URL del servidor de arriba.</p>
              <p>3. Como autenticación, elegí Bearer Token y pegá este token.</p>
            </div>
            <button onClick={() => setRevealed(null)}
              className="w-full bg-primary-600 hover:bg-primary-700 text-white text-sm font-medium rounded-xl px-4 py-2 transition-colors">
              Listo, ya lo copié
            </button>
          </div>
        </div>
      )}
    </>
  )
}
