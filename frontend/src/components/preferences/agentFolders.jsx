import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight, FolderKanban, FolderOpen } from 'lucide-react'
import { Icon } from '../ui/Icon'
import { OverflowMenu } from '../ui/OverflowMenu'
import { folderDisplayName } from '../../lib/agentFolders'

/**
 * Un solo campo para crear o vincular una carpeta: al escribir sugiere proyectos (los
 * que se pueden vincular). Elegir uno la deja vinculada; si no, "Crear carpeta «X»".
 * En modo `linkOnly` (vincular una carpeta que ya existe) solo ofrece proyectos.
 */
export function FolderNameInput({ projects, onPickProject, onCreateNamed, onCancel, linkOnly = false, busy = false, autoFocus = true }) {
  const [q, setQ] = useState('')
  const name = q.trim()
  const suggestions = projects(q).slice(0, 8)

  return (
    <div className="rounded-xl border border-gray-200 dark:border-gray-600 p-2 bg-white dark:bg-gray-800">
      <input
        autoFocus={autoFocus}
        value={q}
        onChange={e => setQ(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape') onCancel()
          if (e.key === 'Enter' && name && !linkOnly && !busy) onCreateNamed(name)
        }}
        placeholder={linkOnly ? 'Buscá el proyecto…' : 'Nombre de la carpeta o un proyecto…'}
        className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
      />
      <div className="mt-1 max-h-56 overflow-y-auto">
        {suggestions.map(p => (
          <button key={p.id} type="button" disabled={busy} onClick={() => onPickProject(p)}
            className="w-full flex items-center gap-2 text-left px-3 py-2 rounded-lg text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50">
            <Icon as={FolderKanban} size={15} className="text-primary-500" />
            <span className="truncate">{p.name}</span>
            <span className="ml-auto text-xs text-gray-400">vincular</span>
          </button>
        ))}
        {!linkOnly && name && (
          <button type="button" disabled={busy} onClick={() => onCreateNamed(name)}
            className="w-full text-left px-3 py-2 rounded-lg text-sm font-medium text-primary-600 dark:text-primary-400 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50">
            Crear carpeta «{name}»
          </button>
        )}
        {linkOnly && suggestions.length === 0 && (
          <p className="px-3 py-2 text-xs text-gray-400">
            {q ? 'No hay proyectos con ese nombre' : 'No hay proyectos para vincular'} (solo los activos donde estás en el equipo).
          </p>
        )}
      </div>
      <div className="flex justify-end mt-1">
        <button type="button" onClick={onCancel} className="text-xs text-gray-500 hover:text-gray-700 dark:hover:text-gray-300 px-2 py-1">Cancelar</button>
      </div>
    </div>
  )
}

/** Encabezado plegable de una sección (una carpeta o "Sin carpeta"). */
export function FolderHeader({ folder, count, collapsed, onToggle, menuItems = [], renaming, onRename, onCancelRename }) {
  const [draft, setDraft] = useState(folder?.name ?? '')
  const linked = folder?.project
  const inactive = linked && linked.active === false

  return (
    <div className="flex items-center gap-2 py-1.5">
      <button type="button" onClick={onToggle} aria-expanded={!collapsed}
        className="flex items-center gap-2 min-w-0 flex-1 text-left">
        <Icon as={ChevronRight} size={14} className={`text-gray-400 transition-transform ${collapsed ? '' : 'rotate-90'}`} />
        <Icon as={linked ? FolderKanban : FolderOpen} size={15} className={linked ? 'text-primary-500' : 'text-gray-400'} />
        {renaming ? (
          <input
            autoFocus
            value={draft}
            onClick={e => e.stopPropagation()}
            onChange={e => setDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && draft.trim()) onRename(draft.trim())
              if (e.key === 'Escape') onCancelRename()
            }}
            onBlur={() => (draft.trim() && draft.trim() !== folder.name ? onRename(draft.trim()) : onCancelRename())}
            className="min-w-0 flex-1 px-2 py-0.5 text-sm border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
          />
        ) : (
          <span className="text-sm font-semibold text-gray-800 dark:text-gray-200 truncate">
            {folder ? folderDisplayName(folder) : 'Sin carpeta'}
          </span>
        )}
        <span className="text-xs text-gray-400 flex-shrink-0">{count}</span>
      </button>
      {linked && !renaming && (
        inactive ? (
          <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 flex-shrink-0"
            title="El proyecto está inactivo. Podés archivar la carpeta desde el menú.">
            Proyecto inactivo
          </span>
        ) : (
          <Link to={`/proyectos/${linked.id}`}
            className="text-[11px] px-2 py-0.5 rounded-full bg-primary-50 dark:bg-primary-900/30 text-primary-700 dark:text-primary-400 hover:underline flex-shrink-0">
            Proyecto
          </Link>
        )
      )}
      {menuItems.length > 0 && <OverflowMenu items={menuItems} />}
    </div>
  )
}

/** "Mover a…": lista de carpetas activas + "Sin carpeta". Funciona igual en el celular. */
export function MoveToDialog({ token, folders, onPick, onClose, busy }) {
  const options = [...folders.filter(f => !f.archivedAt), null]
  return (
    <div className="fixed inset-0 bg-black/40 flex items-end sm:items-center justify-center z-50 p-4" onClick={onClose}>
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-sm p-4" onClick={e => e.stopPropagation()}
        role="dialog" aria-label={`Mover ${token.label || 'agente'}`}>
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-1">Mover «{token.label || '(sin nombre)'}» a…</h3>
        <p className="text-xs text-gray-400 dark:text-gray-500 mb-3">
          Si la carpeta está vinculada a un proyecto, el agente se suma a su equipo. Al sacarlo, deja ese equipo
          (salvo que alguien lo haya sumado a mano desde el proyecto).
        </p>
        <div className="max-h-72 overflow-y-auto space-y-1">
          {options.map(f => {
            const current = (f?.id ?? null) === (token.folderId ?? null)
            return (
              <button key={f?.id ?? 'none'} type="button" disabled={busy || current} onClick={() => onPick(f?.id ?? null)}
                className="w-full flex items-center gap-2 text-left px-3 py-2 rounded-lg text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-60 disabled:hover:bg-transparent">
                <Icon as={f?.project ? FolderKanban : FolderOpen} size={15} className={f?.project ? 'text-primary-500' : 'text-gray-400'} />
                <span className="truncate">{f ? folderDisplayName(f) : 'Sin carpeta'}</span>
                {current && <span className="ml-auto text-xs text-gray-400">actual</span>}
                {!current && f?.project && <span className="ml-auto text-xs text-gray-400">se suma al equipo</span>}
              </button>
            )
          })}
        </div>
        <button type="button" onClick={onClose}
          className="w-full mt-3 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 text-sm font-medium rounded-xl py-2">
          Cancelar
        </button>
      </div>
    </div>
  )
}

/**
 * Duplicar un agente: nombre (por default "<nombre> (copia)") y carpeta (por default la
 * del original). El backend copia descripción, rol, color, recordatorio, canales y si es
 * compartible; el secret del webhook es nuevo y el link para compartir no se copia.
 */
export function DuplicateAgentDialog({ token, folders, onSubmit, onClose, busy }) {
  const active = folders.filter(f => !f.archivedAt)
  const [label, setLabel] = useState(`${token.label || `Agente #${token.id}`} (copia)`)
  const [folderId, setFolderId] = useState(active.some(f => f.id === token.folderId) ? String(token.folderId) : '')
  const submit = () => onSubmit({ label: label.trim(), folderId: folderId ? Number(folderId) : null })
  return (
    <div className="fixed inset-0 bg-black/40 flex items-end sm:items-center justify-center z-50 p-4" onClick={onClose}>
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-sm p-4" onClick={e => e.stopPropagation()}
        role="dialog" aria-label={`Duplicar ${token.label || 'agente'}`}>
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-1">Duplicar «{token.label || '(sin nombre)'}»</h3>
        <p className="text-xs text-gray-400 dark:text-gray-500 mb-3">
          Se copian la descripción, el rol, el color, el recordatorio y los avisos. El agente nuevo tiene su propio token
          (lo vas a ver una sola vez) y, si es compartible, le falta cargar su propio link.
        </p>
        <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1" htmlFor="dup-label">Nombre</label>
        <input id="dup-label" autoFocus value={label} onChange={e => setLabel(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && label.trim() && !busy) submit() }}
          className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white mb-3" />
        <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1" htmlFor="dup-folder">Carpeta</label>
        <select id="dup-folder" value={folderId} onChange={e => setFolderId(e.target.value)}
          className="w-full px-2 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white">
          <option value="">Sin carpeta</option>
          {active.map(f => <option key={f.id} value={f.id}>{folderDisplayName(f)}</option>)}
        </select>
        <div className="flex gap-2 mt-4">
          <button type="button" onClick={onClose}
            className="flex-1 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 text-sm font-medium rounded-xl py-2">
            Cancelar
          </button>
          <button type="button" disabled={busy || !label.trim()} onClick={submit}
            className="flex-1 bg-primary-600 hover:bg-primary-700 disabled:opacity-50 text-white text-sm font-medium rounded-xl py-2">
            {busy ? 'Duplicando…' : 'Duplicar'}
          </button>
        </div>
      </div>
    </div>
  )
}
