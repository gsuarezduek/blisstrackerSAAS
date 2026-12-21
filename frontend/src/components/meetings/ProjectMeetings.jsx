import { useState, useEffect, useRef, useMemo } from 'react'
import api from '../../api/client'
import { avatarUrl } from '../../utils/avatarUrl'
import CollaborativeRichTextEditor from '../CollaborativeRichTextEditor'
import HowToButton from '../HowToButton'
import MeetingAutoSummaryTest from './MeetingAutoSummaryTest'
import { CalendarDays, Search, X } from 'lucide-react'
import { Icon } from '../ui/Icon'

// ─── Constantes ───────────────────────────────────────────────────────────────

const MEETING_TYPES = [
  { value: 'internal', label: 'Interna (equipo)', short: 'Interna',
    badge: 'bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300',
    border: 'border-blue-200 dark:border-blue-800' },
  { value: 'client',   label: 'Con cliente',      short: 'Cliente',
    badge: 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300',
    border: 'border-emerald-200 dark:border-emerald-800' },
]
const typeMeta = (t) => MEETING_TYPES.find(x => x.value === t) || MEETING_TYPES[0]

// Opciones del selector de responsable: equipo del proyecto primero, resto del
// workspace después (mismo criterio que AddTaskModal). Cualquiera es asignable.
function OwnerOptions({ members }) {
  const team   = members.filter(m => m.inTeam)
  const others = members.filter(m => !m.inTeam)
  return (
    <>
      <option value="">—</option>
      {team.length > 0 && (
        <optgroup label="Equipo del proyecto">
          {team.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
        </optgroup>
      )}
      {others.length > 0 && (
        <optgroup label="Otros del workspace">
          {others.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
        </optgroup>
      )}
    </>
  )
}

const MONTHS_SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']

function dateLabel(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str || '')
  if (!m) return str || '—'
  return `${parseInt(m[3])} ${MONTHS_SHORT[parseInt(m[2]) - 1]} ${m[1]}`
}

// Duración en minutos → "1h 05m" / "12m".
function fmtDuration(mins) {
  if (mins == null) return null
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`
}

// Cronómetro en curso (segundos transcurridos) → "12:34" / "1:02:05".
function fmtElapsed(secs) {
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  const s = secs % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

// ─── AddParticipant ─────────────────────────────────────────────────────────
// Dropdown para sumar un participante (equipo del proyecto primero, resto después).

function AddParticipant({ members, existingIds, onAdd }) {
  const [open, setOpen] = useState(false)
  const avail = members.filter(m => !existingIds.has(m.id))
  if (avail.length === 0) return null
  const team   = avail.filter(m => m.inTeam)
  const others = avail.filter(m => !m.inTeam)

  function pick(id) { onAdd(id); setOpen(false) }

  return (
    <div className="relative">
      <button
        onClick={() => setOpen(o => !o)}
        className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1 rounded-full border border-dashed border-gray-300 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:border-primary-400 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
      >
        + Participante
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute left-0 mt-1 z-20 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl shadow-lg w-56 max-h-72 overflow-y-auto py-1">
            {team.length > 0 && (
              <>
                <p className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-gray-400 dark:text-gray-500">Equipo del proyecto</p>
                {team.map(m => (
                  <button key={m.id} onClick={() => pick(m.id)} className="w-full text-left px-3 py-1.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700/60 flex items-center gap-2">
                    <img src={avatarUrl(m.avatar)} alt="" className="w-5 h-5 rounded-full object-cover" />{m.name}
                  </button>
                ))}
              </>
            )}
            {others.length > 0 && (
              <>
                <p className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-gray-400 dark:text-gray-500">Otros del workspace</p>
                {others.map(m => (
                  <button key={m.id} onClick={() => pick(m.id)} className="w-full text-left px-3 py-1.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700/60 flex items-center gap-2">
                    <img src={avatarUrl(m.avatar)} alt="" className="w-5 h-5 rounded-full object-cover" />{m.name}
                  </button>
                ))}
              </>
            )}
          </div>
        </>
      )}
    </div>
  )
}

// ─── TodoItem ─────────────────────────────────────────────────────────────────

function TodoItem({ todo, members, canEdit, onUpdate, onDelete }) {
  const [editing, setEditing]       = useState(false)
  const [titleDraft, setTitleDraft] = useState(todo.title)
  const inputRef = useRef(null)

  useEffect(() => { setTitleDraft(todo.title) }, [todo.title])

  function saveTitle() {
    const trimmed = titleDraft.trim()
    if (trimmed && trimmed !== todo.title) onUpdate(todo.id, { title: trimmed })
    else setTitleDraft(todo.title)
    setEditing(false)
  }

  const owner = members.find(m => m.id === todo.ownerId)

  return (
    <div className={`flex items-center gap-2.5 py-1.5 group rounded-lg px-1 transition-colors hover:bg-gray-50 dark:hover:bg-gray-700/50 ${todo.done ? 'opacity-60' : ''}`}>
      <button
        onClick={() => canEdit && onUpdate(todo.id, { done: !todo.done })}
        disabled={!canEdit}
        className={`w-5 h-5 shrink-0 rounded border-2 flex items-center justify-center transition-colors ${
          todo.done ? 'bg-green-500 border-green-500 text-white' : 'border-gray-300 dark:border-gray-500 hover:border-green-400'
        } disabled:cursor-not-allowed`}
      >
        {todo.done && <span className="text-[10px] font-bold">✓</span>}
      </button>

      {editing && canEdit ? (
        <input
          ref={inputRef}
          type="text"
          autoFocus
          className="flex-1 text-sm bg-transparent border-b border-primary-400 text-gray-800 dark:text-gray-200 focus:outline-none py-0.5"
          value={titleDraft}
          onChange={e => setTitleDraft(e.target.value)}
          onBlur={saveTitle}
          onKeyDown={e => {
            if (e.key === 'Enter')  saveTitle()
            if (e.key === 'Escape') { setTitleDraft(todo.title); setEditing(false) }
          }}
        />
      ) : (
        <span
          onClick={() => canEdit && setEditing(true)}
          className={`flex-1 text-sm leading-snug ${canEdit ? 'cursor-text' : ''} ${
            todo.done ? 'line-through text-gray-400 dark:text-gray-500' : 'text-gray-800 dark:text-gray-200'
          }`}
          title={canEdit ? 'Click para editar' : undefined}
        >
          {todo.title}
        </span>
      )}

      {canEdit ? (
        <select
          value={todo.ownerId ?? ''}
          onChange={e => onUpdate(todo.id, { ownerId: e.target.value || null })}
          className="text-xs border border-gray-200 dark:border-gray-600 rounded-lg px-2 py-1 bg-white dark:bg-gray-700 text-gray-600 dark:text-gray-400 focus:outline-none focus:ring-1 focus:ring-primary-400 max-w-[120px]"
        >
          <OwnerOptions members={members} />
        </select>
      ) : owner ? (
        <span className="text-xs text-gray-500 dark:text-gray-400 max-w-[120px] truncate">{owner.name}</span>
      ) : null}

      {owner && (
        <img src={avatarUrl(owner.avatar)} alt={owner.name} title={owner.name} className="w-6 h-6 rounded-full object-cover shrink-0" />
      )}

      {canEdit && (
        <button
          onClick={() => { if (confirm('¿Eliminar esta tarea de la reunión?')) onDelete(todo.id) }}
          className="opacity-0 group-hover:opacity-100 text-gray-400 hover:text-red-500 text-sm transition-all px-1"
        >
          <Icon as={X} size={16} />
        </button>
      )}
    </div>
  )
}

// ─── QuickAddTodo ─────────────────────────────────────────────────────────────

function QuickAddTodo({ onAdd }) {
  const [text, setText] = useState('')
  const inputRef = useRef(null)

  // Se limpia solo si se guardó: si falla, el texto queda (el error lo muestra la página).
  async function submit() {
    if (!text.trim()) return
    try {
      await onAdd(text.trim())
      setText('')
    } catch { /* el error ya está arriba, en la página; el texto queda para reintentar */ }
    inputRef.current?.focus()
  }

  return (
    <div className="flex items-center gap-2 px-1 py-1.5 border-t border-gray-100 dark:border-gray-700 mt-1">
      <span className="w-5 h-5 shrink-0 rounded border-2 border-dashed border-gray-300 dark:border-gray-600" />
      <input
        ref={inputRef}
        type="text"
        className="flex-1 text-sm bg-transparent text-gray-700 dark:text-gray-300 placeholder-gray-400 focus:outline-none"
        placeholder="Nueva tarea... (Enter para guardar)"
        value={text}
        onChange={e => setText(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter')  submit()
          if (e.key === 'Escape') setText('')
        }}
      />
    </div>
  )
}

// ─── MeetingTimer ─────────────────────────────────────────────────────────────

function MeetingTimer({ meeting, canEdit, onStart, onFinish }) {
  const [, force] = useState(0)
  const [busy, setBusy] = useState(false)

  // Tick cada segundo mientras la reunión está en curso (cronómetro vivo).
  useEffect(() => {
    if (!meeting.running) return
    const id = setInterval(() => force(n => n + 1), 1000)
    return () => clearInterval(id)
  }, [meeting.running])

  async function handleStartClick() {
    setBusy(true)
    try { await onStart() } finally { setBusy(false) }
  }
  async function handleFinishClick() {
    setBusy(true)
    try { await onFinish() } finally { setBusy(false) }
  }

  if (meeting.running) {
    const secs = Math.max(0, Math.floor((Date.now() - new Date(meeting.startedAt).getTime()) / 1000))
    return (
      <div className="flex items-center gap-3">
        <span className="inline-flex items-center gap-1.5 text-sm font-mono font-semibold text-red-600 dark:text-red-400">
          <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
          {fmtElapsed(secs)}
        </span>
        {canEdit && (
          <button
            onClick={handleFinishClick}
            disabled={busy}
            className="text-xs font-medium px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white transition-colors disabled:opacity-50"
          >
            {busy ? 'Finalizando…' : '■ Finalizar'}
          </button>
        )}
      </div>
    )
  }

  if (meeting.durationMins != null) {
    return (
      <span className="text-sm font-semibold text-gray-700 dark:text-gray-200">
        {fmtDuration(meeting.durationMins)}
      </span>
    )
  }

  return canEdit ? (
    <button
      onClick={handleStartClick}
      disabled={busy}
      className="text-xs font-medium px-3 py-1.5 rounded-lg bg-green-600 hover:bg-green-700 text-white transition-colors disabled:opacity-50"
    >
      {busy ? 'Iniciando…' : '▶ Iniciar reunión'}
    </button>
  ) : (
    <span className="text-xs text-gray-400 dark:text-gray-500">Sin iniciar</span>
  )
}

// ─── MeetingCard ──────────────────────────────────────────────────────────────

function MeetingCard({ meeting, members, canEdit, expanded, onToggle, onSave, onDelete, onStart, onFinish,
                       onAddParticipant, onRemoveParticipant, onAddTodo, onUpdateTodo, onDeleteTodo, onTranscribeTest, canRecord }) {
  const tm = typeMeta(meeting.type)

  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting]         = useState(false)
  const [titleDraft, setTitleDraft]     = useState(meeting.title || '')

  useEffect(() => { setTitleDraft(meeting.title || '') }, [meeting.title])

  function saveTitle() {
    const trimmed = titleDraft.trim()
    if (trimmed !== (meeting.title || '')) onSave(meeting.id, { title: trimmed })
  }

  const doneCount  = meeting.todos.filter(t => t.done).length
  const totalCount = meeting.todos.length

  const sortedTodos = [...meeting.todos].sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1
    return a.order - b.order
  })

  return (
    <div className={`bg-white dark:bg-gray-800 rounded-2xl border border-l-4 ${tm.border} transition-all`}
         style={{ borderLeftColor: meeting.type === 'client' ? '#10b981' : '#3b82f6' }}>
      {/* Header (colapsable) */}
      <div className="flex items-center gap-3 px-4 py-3 cursor-pointer select-none" onClick={onToggle}>
        <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${tm.badge}`}>
          {tm.short}
        </span>
        {meeting.title ? (
          <span className="flex items-baseline gap-2 min-w-0">
            <span className="text-sm font-semibold text-gray-800 dark:text-gray-200 truncate">{meeting.title}</span>
            <span className="text-[11px] text-gray-400 dark:text-gray-500 shrink-0">{dateLabel(meeting.date)}</span>
          </span>
        ) : (
          <span className="text-sm font-semibold text-gray-800 dark:text-gray-200">{dateLabel(meeting.date)}</span>
        )}
        <div className="flex-1" />
        {meeting.running && (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-red-600 dark:text-red-400">
            <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" /> En curso
          </span>
        )}
        {!meeting.running && meeting.durationMins != null && (
          <span className="text-[11px] text-gray-400 dark:text-gray-500">{fmtDuration(meeting.durationMins)}</span>
        )}
        {totalCount > 0 && (
          <span className="text-[11px] text-gray-400 dark:text-gray-500">{doneCount}/{totalCount}</span>
        )}
        <span className={`text-gray-400 text-xs transition-transform ${expanded ? 'rotate-90' : ''}`}>▶</span>
      </div>

      {/* Cuerpo */}
      {expanded && (
        <div className="px-4 pb-4 pt-1 space-y-4 border-t border-gray-100 dark:border-gray-700" onClick={e => e.stopPropagation()}>
          {/* Título */}
          <div className="pt-3">
            <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">Título</label>
            <input
              type="text"
              value={titleDraft}
              disabled={!canEdit}
              maxLength={120}
              placeholder="Ej: Kickoff de campaña, Revisión mensual…"
              onChange={e => setTitleDraft(e.target.value)}
              onBlur={saveTitle}
              onKeyDown={e => {
                if (e.key === 'Enter')  { e.target.blur() }
                if (e.key === 'Escape') { setTitleDraft(meeting.title || ''); e.target.blur() }
              }}
              className="w-full max-w-md text-sm border border-gray-200 dark:border-gray-600 rounded-lg px-3 py-1.5 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-primary-400 disabled:opacity-60"
            />
          </div>

          {/* Fecha · Tipo · Cronómetro */}
          <div className="flex flex-wrap gap-x-6 gap-y-3 items-end pt-3">
            <div>
              <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">Fecha</label>
              <input
                type="date"
                value={meeting.date}
                disabled={!canEdit}
                onChange={e => onSave(meeting.id, { date: e.target.value })}
                className="text-sm border border-gray-200 dark:border-gray-600 rounded-lg px-3 py-1.5 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-primary-400 disabled:opacity-60"
              />
            </div>
            <div>
              <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">Tipo</label>
              <select
                value={meeting.type}
                disabled={!canEdit || meeting.started}
                onChange={e => onSave(meeting.id, { type: e.target.value })}
                className="text-sm border border-gray-200 dark:border-gray-600 rounded-lg px-3 py-1.5 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-primary-400 disabled:opacity-60"
              >
                {MEETING_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">Duración</label>
              <MeetingTimer
                meeting={meeting}
                canEdit={canEdit}
                onStart={() => onStart(meeting.id)}
                onFinish={() => onFinish(meeting.id)}
              />
            </div>
          </div>

          {/* Participantes */}
          <div>
            <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1.5">Participantes</label>
            <div className="flex flex-wrap items-center gap-2">
              {(meeting.participants || []).map(p => {
                const live = p.taskStatus === 'IN_PROGRESS'
                const done = p.taskStatus === 'COMPLETED'
                return (
                  <span
                    key={p.id}
                    className="inline-flex items-center gap-1.5 text-xs font-medium pl-1 pr-2 py-0.5 rounded-full bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200"
                    title={live ? 'En reunión' : done ? 'Tiempo registrado' : ''}
                  >
                    <img src={avatarUrl(p.avatar)} alt="" className="w-5 h-5 rounded-full object-cover" />
                    {p.name}
                    {live && <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />}
                    {done && <span className="text-green-500">✓</span>}
                    {canEdit && !meeting.started && (
                      <button
                        onClick={() => onRemoveParticipant(meeting.id, p.userId)}
                        className="text-gray-400 hover:text-red-500 ml-0.5"
                        title="Quitar"
                      >
                        <Icon as={X} size={16} />
                      </button>
                    )}
                  </span>
                )
              })}
              {canEdit && !meeting.started && (
                <AddParticipant
                  members={members}
                  existingIds={new Set((meeting.participants || []).map(p => p.userId))}
                  onAdd={userId => onAddParticipant(meeting.id, userId)}
                />
              )}
            </div>
            {(meeting.participants || []).length === 0 && !canEdit && (
              <p className="text-xs text-gray-400 dark:text-gray-500">Sin participantes.</p>
            )}
            <p className="text-[10px] text-gray-400 dark:text-gray-500 mt-1.5 leading-snug">
              {meeting.started
                ? 'Al iniciar se cuenta el tiempo de cada participante en este proyecto; al finalizar queda registrado como tiempo del proyecto.'
                : 'Al iniciar la reunión se contará el tiempo de cada participante en este proyecto. No se puede iniciar si alguien tiene una tarea en curso.'}
            </p>
          </div>

          {/* Resumen automático — aparte de las notas manuales de abajo */}
          {canEdit && (canRecord || meeting.aiSummary) && (
            <MeetingAutoSummaryTest
              meetingId={meeting.id}
              canRecord={canRecord}
              savedTranscript={meeting.aiTranscript}
              savedSummary={meeting.aiSummary}
              onTranscribe={onTranscribeTest}
            />
          )}

          {/* Notas — colaborativas en tiempo real (ver CollaborativeRichTextEditor) */}
          <div>
            <label className="text-xs text-gray-500 dark:text-gray-400">Notas / Anotaciones de la reunión</label>
            <div className="mt-1">
              <CollaborativeRichTextEditor
                key={`meeting:${meeting.id}:${canEdit}`}
                docKey={`meeting:${meeting.id}`}
                editable={canEdit}
                fallbackContent={meeting.notes || ''}
                emptyText="Sin anotaciones todavía."
                minHeight={200}
              />
            </div>
          </div>

          {/* Tareas */}
          <div>
            <label className="text-xs text-gray-500 dark:text-gray-400">Tareas / Compromisos</label>
            <div className="mt-1">
              {sortedTodos.length === 0 && !canEdit && (
                <p className="text-xs text-gray-400 dark:text-gray-500 py-2">Sin tareas registradas.</p>
              )}
              {sortedTodos.map(todo => (
                <TodoItem
                  key={todo.id}
                  todo={todo}
                  members={members}
                  canEdit={canEdit}
                  onUpdate={onUpdateTodo}
                  onDelete={onDeleteTodo}
                />
              ))}
              {canEdit && <QuickAddTodo onAdd={title => onAddTodo(meeting.id, title)} />}
            </div>
            <p className="text-[10px] text-gray-400 dark:text-gray-500 mt-1.5 leading-snug">
              Al finalizar la reunión, las tareas con responsable pasan solas al dashboard de esa persona (en este proyecto). Si cambiás el responsable, la tarea se mueve; al completarla, se tilda sola acá.
            </p>
          </div>

          {/* Eliminar */}
          {canEdit && (
            <div className="flex justify-end pt-1 border-t border-gray-100 dark:border-gray-700">
              <button
                onClick={() => setConfirmDelete(true)}
                className="text-xs text-red-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 px-2 py-1 rounded-lg transition-colors mt-2"
              >
                Eliminar reunión
              </button>
            </div>
          )}
        </div>
      )}

      {/* Confirmación de eliminación */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40" onClick={() => !deleting && setConfirmDelete(false)}>
          <div
            className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 shadow-xl w-full max-w-md p-5"
            onClick={e => e.stopPropagation()}
          >
            <h3 className="text-base font-bold text-gray-900 dark:text-white">¿Eliminar {meeting.title ? `“${meeting.title}”` : `la reunión del ${dateLabel(meeting.date)}`}?</h3>
            <p className="text-sm text-gray-500 dark:text-gray-400 mt-2">
              Se borrarán las notas y las tareas de la reunión. Esta acción no se puede deshacer.
            </p>
            <div className="flex items-center justify-end gap-2 mt-5">
              <button
                onClick={() => setConfirmDelete(false)}
                disabled={deleting}
                className="px-4 py-2 text-sm font-medium text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-xl transition-colors disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                onClick={() => { setDeleting(true); onDelete(meeting.id) }}
                disabled={deleting}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-sm font-medium rounded-xl transition-colors"
              >
                {deleting ? 'Eliminando…' : 'Eliminar reunión'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── ProjectMeetings (root) ─────────────────────────────────────────────────────

const MEETINGS_PAGE_SIZE = 5

export default function ProjectMeetings({ projectId, canEdit, deepLinkMeetingId }) {
  const [meetings, setMeetings]       = useState([])
  const [total, setTotal]             = useState(0)
  const [members, setMembers]         = useState([])
  const [loading, setLoading]         = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError]             = useState('')
  const [openId, setOpenId]           = useState(null)
  const [creating, setCreating]       = useState(false)
  const [query, setQuery]             = useState('')
  // ¿Hay saldo para transcribir? Mientras no se sabe (null) el botón "Grabar" no se
  // muestra: mejor que aparezca un instante tarde a que aparezca y después falle.
  const [canRecord, setCanRecord]     = useState(false)

  const hasMore = meetings.length < total

  // Buscador: filtra en memoria por título y fecha (label legible + fecha cruda).
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return meetings
    return meetings.filter(m => {
      const hay = `${m.title || ''} ${m.date || ''} ${dateLabel(m.date)}`.toLowerCase()
      return hay.includes(q)
    })
  }, [meetings, query])

  useEffect(() => {
    let alive = true
    setLoading(true)
    api.get(`/projects/${projectId}/meetings`, { params: { take: MEETINGS_PAGE_SIZE } })
      .then(r => {
        if (!alive) return
        const loaded = r.data.meetings || []
        setMeetings(loaded)
        setTotal(r.data.total ?? loaded.length)
        setMembers(r.data.members || [])
        // Deep-link desde "Iniciar" en el Dashboard (Task "reserva" de Calendario):
        // abre directo la reunión recién arrancada para tomar notas. Al ser la más
        // nueva, siempre cae en esta primera página.
        if (deepLinkMeetingId && loaded.some(m => m.id === deepLinkMeetingId)) {
          setOpenId(deepLinkMeetingId)
        }
      })
      .catch(() => { if (alive) setError('No se pudieron cargar las reuniones') })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  useEffect(() => {
    if (!canEdit) return
    let alive = true
    api.get(`/projects/${projectId}/meetings/transcription-status`)
      .then(r => { if (alive) setCanRecord(!!r.data.available) })
      .catch(() => {})
    return () => { alive = false }
  }, [projectId, canEdit])

  async function handleLoadMore() {
    setLoadingMore(true)
    try {
      const { data } = await api.get(`/projects/${projectId}/meetings`, {
        params: { skip: meetings.length, take: MEETINGS_PAGE_SIZE },
      })
      setMeetings(prev => [...prev, ...(data.meetings || [])])
      setTotal(data.total ?? total)
    } catch {
      setError('No se pudieron cargar más reuniones')
    } finally {
      setLoadingMore(false)
    }
  }

  // Al buscar, traemos de una vez el resto de las reuniones (el buscador solo
  // filtra sobre lo ya cargado) para que la búsqueda no quede acotada a la página visible.
  useEffect(() => {
    if (!query.trim() || meetings.length >= total || loadingMore) return
    handleLoadMore()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query])

  function replaceMeeting(updated) {
    setMeetings(prev => prev.map(m => m.id === updated.id ? { ...updated, todos: updated.todos ?? m.todos } : m))
  }

  async function handleCreate() {
    setCreating(true)
    setError('')
    try {
      const { data } = await api.post(`/projects/${projectId}/meetings`, {})
      setMeetings(prev => [{ ...data, todos: data.todos || [] }, ...prev])
      setTotal(t => t + 1)
      setOpenId(data.id)
    } catch (e) {
      setError(e.response?.data?.error || 'No se pudo crear la reunión')
    } finally {
      setCreating(false)
    }
  }

  async function handleSaveMeeting(id, patch) {
    try {
      const { data } = await api.patch(`/projects/${projectId}/meetings/${id}`, patch)
      replaceMeeting(data)
    } catch (e) { setError(e.response?.data?.error || 'No se pudo guardar') }
  }

  async function handleDeleteMeeting(id) {
    setMeetings(prev => prev.filter(m => m.id !== id))
    setTotal(t => Math.max(0, t - 1))
    try { await api.delete(`/projects/${projectId}/meetings/${id}`) }
    catch { setError('No se pudo eliminar') }
  }

  async function handleStart(id) {
    try {
      const { data } = await api.post(`/projects/${projectId}/meetings/${id}/start`)
      replaceMeeting(data)
    } catch (e) { setError(e.response?.data?.error || 'No se pudo iniciar') }
  }

  async function handleFinish(id) {
    try {
      const { data } = await api.post(`/projects/${projectId}/meetings/${id}/finish`)
      replaceMeeting(data)
    } catch (e) { setError(e.response?.data?.error || 'No se pudo finalizar') }
  }

  async function handleAddParticipant(meetingId, userId) {
    try {
      const { data } = await api.post(`/projects/${projectId}/meetings/${meetingId}/participants`, { userId })
      replaceMeeting(data)
    } catch (e) { setError(e.response?.data?.error || 'No se pudo agregar el participante') }
  }

  async function handleRemoveParticipant(meetingId, userId) {
    try {
      const { data } = await api.delete(`/projects/${projectId}/meetings/${meetingId}/participants/${userId}`)
      replaceMeeting(data)
    } catch (e) { setError(e.response?.data?.error || 'No se pudo quitar el participante') }
  }

  function patchTodos(meetingId, fn) {
    setMeetings(prev => prev.map(m => m.id === meetingId ? { ...m, todos: fn(m.todos) } : m))
  }

  async function handleAddTodo(meetingId, title) {
    try {
      const { data } = await api.post(`/projects/${projectId}/meetings/${meetingId}/todos`, { title })
      patchTodos(meetingId, todos => [...todos, data])
    } catch (e) {
      setError(e.response?.data?.error || 'No se pudo agregar la tarea')
      throw e // QuickAddTodo conserva el texto
    }
  }

  function findMeetingOf(todoId) {
    return meetings.find(m => m.todos.some(t => t.id === todoId))
  }

  async function handleUpdateTodo(todoId, patch) {
    const meeting = findMeetingOf(todoId)
    if (!meeting) return
    const previous = meeting.todos.find(t => t.id === todoId)
    patchTodos(meeting.id, todos => todos.map(t => t.id === todoId ? { ...t, ...patch } : t))
    try {
      const { data } = await api.patch(`/projects/${projectId}/meetings/${meeting.id}/todos/${todoId}`, patch)
      patchTodos(meeting.id, todos => todos.map(t => t.id === todoId ? data : t))
    } catch (e) {
      // Vuelve atrás: en un proyecto privado, un responsable de afuera del equipo se
      // rechaza (400) y la pantalla no puede quedar mostrándolo como asignado.
      patchTodos(meeting.id, todos => todos.map(t => t.id === todoId ? previous : t))
      setError(e.response?.data?.error || 'No se pudo guardar la tarea')
    }
  }

  async function handleDeleteTodo(todoId) {
    const meeting = findMeetingOf(todoId)
    if (!meeting) return
    patchTodos(meeting.id, todos => todos.filter(t => t.id !== todoId))
    try { await api.delete(`/projects/${projectId}/meetings/${meeting.id}/todos/${todoId}`) }
    catch { setError('No se pudo eliminar la tarea') }
  }

  // Resumen automático: sube el audio grabado en el navegador y, si detectó voz,
  // guarda transcript+summary en la reunión (persistido server-side) — devuelve
  // { transcript, summary } para que el componente avise si no detectó voz esta vez.
  async function handleTranscribeTest(meetingId, blob, filename) {
    const formData = new FormData()
    formData.append('audio', blob, filename)
    let data
    try {
      ({ data } = await api.post(`/projects/${projectId}/meetings/${meetingId}/transcribe-test`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      }))
    } catch (e) {
      // Se quedó sin saldo entre que se abrió la pantalla y se subió el audio: el
      // botón desaparece para las próximas (el componente ofrece bajar este audio).
      if (e.response?.data?.code === 'TRANSCRIPTION_UNAVAILABLE') setCanRecord(false)
      throw e
    }
    if (data.summary) {
      setMeetings(prev => prev.map(m => m.id === meetingId ? { ...m, aiTranscript: data.transcript, aiSummary: data.summary } : m))
    }
    return data
  }

  if (loading) {
    return <p className="text-sm text-gray-400 dark:text-gray-500 text-center py-10">Cargando reuniones…</p>
  }

  return (
    <div>
      <div className="flex items-start justify-between gap-3 mb-4">
        <p className="text-sm text-gray-500 dark:text-gray-400 flex items-start gap-1.5">
          <HowToButton topic="proyecto.reuniones" className="mt-0.5" />
          Registro de reuniones del proyecto: fecha, tipo, notas libres y tareas con responsable que se conectan con el dashboard.
        </p>
        {canEdit && (
          <button
            onClick={handleCreate}
            disabled={creating}
            className="px-3 py-2 bg-primary-600 hover:bg-primary-700 disabled:opacity-50 text-white text-sm font-medium rounded-xl transition-colors whitespace-nowrap"
          >
            {creating ? 'Creando…' : '+ Nueva reunión'}
          </button>
        )}
      </div>

      {error && <p className="text-sm text-red-500 mb-3">{error}</p>}

      {total > 3 && (
        <div className="relative mb-3">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none flex"><Icon as={Search} size={15} /></span>
          <input
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Buscar por título o fecha…"
            className="w-full text-sm border border-gray-200 dark:border-gray-600 rounded-xl pl-9 pr-9 py-2 bg-white dark:bg-gray-800 text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-primary-400"
          />
          {query && (
            <button
              onClick={() => setQuery('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-sm"
              title="Limpiar"
            >
              <Icon as={X} size={16} />
            </button>
          )}
        </div>
      )}

      {meetings.length === 0 ? (
        <div className="text-center py-12">
          <p className="mb-3"><Icon as={CalendarDays} size={32} className="inline-block text-gray-300 dark:text-gray-600" /></p>
          <p className="text-sm text-gray-500 dark:text-gray-400">No hay reuniones registradas.</p>
          {canEdit && (
            <p className="text-xs text-gray-400 dark:text-gray-500 mt-1">Creá la primera con "+ Nueva reunión".</p>
          )}
        </div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-10">
          <p className="text-sm text-gray-500 dark:text-gray-400">Ninguna reunión coincide con "{query}".</p>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map(meeting => (
            <MeetingCard
              key={meeting.id}
              meeting={meeting}
              members={members}
              canEdit={canEdit}
              expanded={openId === meeting.id}
              onToggle={() => setOpenId(prev => prev === meeting.id ? null : meeting.id)}
              onSave={handleSaveMeeting}
              onDelete={handleDeleteMeeting}
              onStart={handleStart}
              onFinish={handleFinish}
              onAddParticipant={handleAddParticipant}
              onRemoveParticipant={handleRemoveParticipant}
              onAddTodo={handleAddTodo}
              onUpdateTodo={handleUpdateTodo}
              onDeleteTodo={handleDeleteTodo}
              onTranscribeTest={handleTranscribeTest}
              canRecord={canRecord}
            />
          ))}
        </div>
      )}

      {!query.trim() && hasMore && (
        <div className="flex justify-center mt-4">
          <button
            onClick={handleLoadMore}
            disabled={loadingMore}
            className="text-sm font-medium px-4 py-2 rounded-xl border border-gray-200 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700/60 transition-colors disabled:opacity-50"
          >
            {loadingMore ? 'Cargando…' : `Ver más reuniones (${total - meetings.length})`}
          </button>
        </div>
      )}
    </div>
  )
}
