import { useState, useRef, memo } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import api from '../api/client'
import { renderRichText } from '../utils/richText'
import { fmtMins, activeMinutes, fmtCreatedAt, createdAtTitle, checklistProgress, checklistToneClass } from '../utils/format'
import UserLink from './UserLink'
import useMembers from '../hooks/useMembers'
import StarButton from './dashboard/StarButton'
import ReasonModal from './ventas/ReasonModal'
import { Repeat, MessageSquare, Paperclip, Bot, ListChecks } from 'lucide-react'
import { Icon } from './ui/Icon'
import { OverflowMenu } from './ui/OverflowMenu'
import useMyAgents, { agentName } from '../hooks/useMyAgents'
import DelegateAgentModal from './dashboard/DelegateAgentModal'
import DelegatePersonModal from './dashboard/DelegatePersonModal'
import ScheduleTaskModal, { canScheduleTask } from './dashboard/ScheduleTaskModal'
import { useAuth } from '../context/AuthContext'
import TaskChecklist from './dashboard/TaskChecklist'
import DueDateBadge from './dashboard/DueDateBadge'
import TaskContentPieceLink from './contenido/TaskContentPieceLink'
import { useRewriteFor, RewriteChip, RewriteSuggestionPanel } from './dashboard/RewriteSuggestions'

// Fila de tarea del Dashboard (foco del día, Backlog y Programadas). Una sola acción
// principal visible según el estado — el resto (mover al Backlog, eliminar) vive en
// el menú "⋯" para que la lista no se llene de botones. La tarea EN CURSO no se
// renderiza acá sino en <NowCard>, que tiene cronómetro y sus propias acciones.
//
// Con otra tarea en curso, "Iniciar"/"Retomar" no quedan deshabilitados: pausan la
// activa y arrancan esta en un solo click (el backend sigue exigiendo una sola tarea
// IN_PROGRESS por persona; acá solo se encadenan las dos llamadas que antes el
// usuario tenía que hacer a mano). El tooltip avisa qué tarea se va a pausar.

// onDelegated(task, scope): la tarea pasó a uno de mis agentes (sale de mis listas).
// onReassigned(task): la tarea pasó a otra persona del workspace (sale de mis listas).
// seriesLabel: la fila representa una serie recurrente en Programadas — muestra
// la periodicidad y la próxima fecha en vez de "Aparece el …" (ver groupFutureTasks).
// onScheduled(task): la tarea pasó a otro día (sale de la lista y va a Programadas).
function TaskCard({ task, onUpdate, onDelete, activeTask, backlog, future, seriesLabel, onAddToToday, onBringToToday, onMoveToBacklog, onOpenComments, onDelegated, onReassigned, onScheduled }) {
  // Sin proveedor (tests que montan la fila sola) no hay usuario: no se ofrece programar.
  const user = useAuth()?.user
  const { members } = useMembers()
  const navigate = useNavigate()
  const myAgents = useMyAgents()
  const [loading, setLoading] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [showBlock, setShowBlock] = useState(false)
  const [showDelegate, setShowDelegate] = useState(false)
  const [showDelegatePerson, setShowDelegatePerson] = useState(false)
  const [showSchedule, setShowSchedule] = useState(false)
  // El checklist arranca plegado: la fila es compacta a propósito y el Dashboard ya
  // está cargado. El badge "2/4" alcanza para saber cómo viene; el que quiere tildar
  // lo abre sin salir de la lista ni abrir el detalle.
  const [showChecklist, setShowChecklist] = useState(false)
  // Sugerencia del coach GTD para reformularla (si la tiene): chip en los metadatos,
  // panel con "Usar este texto" / "Está bien así" debajo.
  const rewrite = useRewriteFor(task.id)
  const [showRewrite, setShowRewrite] = useState(false)

  async function patch(endpoint) {
    const { data } = await api.patch(`/tasks/${task.id}/${endpoint}`)
    return data
  }

  async function run(fn) {
    setLoading(true)
    try { await fn() } catch (err) {
      if (err.response?.data?.error) alert(err.response.data.error)
    } finally { setLoading(false) }
  }

  // Iniciar / retomar / desbloquear — si hay otra tarea en curso, primero la pausa.
  // "Iniciar" sobre la Task "reserva" de una invitación de Calendario ya aceptada
  // arranca la reunión real para todos los que aceptaron (ver tasks/lifecycle.controller.js
  // #startTask): la respuesta trae `meetingStarted` en vez de la tarea actualizada — esta
  // Task ya no existe (se reemplazó por las de la reunión), así que se saca de la lista y
  // se manda al usuario a Reuniones del proyecto para tomar notas.
  function startOrSwitch(endpoint) {
    return run(async () => {
      if (activeTask && activeTask.id !== task.id) {
        const { data: paused } = await api.patch(`/tasks/${activeTask.id}/pause`)
        onUpdate(paused)
      }
      // Una tarea marcada como Backlog (isBacklog) no se puede iniciar sin pasarla al día:
      // el Dashboard ya no separa "Para hoy" de Backlog, así que se encadena acá.
      if (task.isBacklog) await patch('add-to-today')
      const data = await patch(endpoint)
      if (data.meetingStarted) {
        onDelete?.(task.id)
        navigate(`/proyectos/${data.projectId}?infoTab=reuniones&meeting=${data.meetingId}`)
        return
      }
      onUpdate(data)
    })
  }

  async function handleDelete(scope) {
    setLoading(true)
    try {
      await api.delete(`/tasks/${task.id}${scope === 'series' ? '?scope=series' : ''}`)
      onDelete(task.id, scope === 'series' ? task.recurrenceId : null)
    } finally {
      setLoading(false)
      setShowDeleteConfirm(false)
    }
  }

  const switching = !!activeTask && activeTask.id !== task.id
  const isBlocked = task.status === 'BLOCKED'
  const isPaused = task.status === 'PAUSED'
  const scheduledLabel = task.scheduledFor
    ? new Date(`${task.scheduledFor}T12:00:00`).toLocaleDateString('es-AR', { weekday: 'short', day: 'numeric', month: 'short' })
    : null

  // Acción principal (una sola, según contexto)
  let primary = null
  if (future) {
    primary = { label: 'Traer a hoy', onClick: () => run(async () => { const { data } = await api.patch(`/tasks/${task.id}/bring-to-today`); onBringToToday?.(data) }) }
  } else if (backlog) {
    primary = { label: 'Agregar a hoy', onClick: () => run(async () => { const { data } = await api.patch(`/tasks/${task.id}/add-to-today`); onAddToToday?.(data) }) }
  } else if (task.status === 'PENDING') {
    primary = { label: 'Iniciar', onClick: () => startOrSwitch('start'), strong: true }
  } else if (isPaused) {
    primary = { label: 'Retomar', onClick: () => startOrSwitch('resume'), strong: true }
  } else if (isBlocked) {
    primary = { label: 'Desbloquear', onClick: () => startOrSwitch('unblock') }
  }

  const menu = []
  // Pasar al día SIN arrancarla: es lo que llena la pestaña "Para hoy" del Dashboard.
  // Va en el menú y no como acción principal porque "Iniciar" (que encadena este mismo
  // add-to-today solo) sigue siendo el gesto más frecuente sobre el depósito.
  if (task.isBacklog && !backlog && !future && onAddToToday) {
    menu.push({ label: 'Agregar a hoy', onClick: () => run(async () => { const { data } = await api.patch(`/tasks/${task.id}/add-to-today`); onAddToToday(data) }) })
  }
  if (!backlog && !future && onMoveToBacklog && task.status === 'PENDING') {
    menu.push({ label: 'Mover al Backlog', onClick: () => run(async () => onUpdate(await patch('move-to-backlog'))) })
  }
  // Programar para otro día (pendiente o pausada, no recurrente). En Programadas es
  // "Cambiar fecha": mismo endpoint, la tarea ya era futura.
  if (onScheduled && canScheduleTask(task, user?.id)) {
    menu.push({ label: future ? 'Cambiar fecha' : 'Programar para otro día', onClick: () => setShowSchedule(true) })
  }
  // Bloquear solo existe desde "en curso" (regla del backend). La tarjeta "Ahora"
  // tiene su propio botón; esto cubre la tarea en curso cuando aparece en una lista.
  if (task.status === 'IN_PROGRESS') {
    menu.push({ label: 'Marcar como bloqueada', onClick: () => setShowBlock(true) })
  }
  // Delegar a mi agente: solo si tengo alguno conectado y la tarea no está en curso
  // (cambiar quién la ejecuta en plena ejecución lo rechaza el backend).
  if (onDelegated && myAgents.length > 0 && ['PENDING', 'PAUSED', 'BLOCKED'].includes(task.status)) {
    menu.push({ label: 'Delegar a mi agente', onClick: () => setShowDelegate(true) })
  }
  // Delegar a otra persona: solo tareas sin empezar — una pausada/bloqueada ya tiene
  // tiempo registrado, y al cambiar el responsable esas horas pasarían a la otra
  // persona en Productividad/Reportes (se leen por userId).
  if (onReassigned && task.status === 'PENDING') {
    menu.push({ label: 'Delegar a otra persona', onClick: () => setShowDelegatePerson(true) })
  }
  if (onOpenComments) menu.push({ label: 'Abrir detalle', onClick: () => onOpenComments(task) })
  if (task.status === 'PENDING' || task.status === 'PAUSED') {
    menu.push({ label: 'Eliminar', danger: true, onClick: () => setShowDeleteConfirm(true) })
  }

  const actions = (
    <>
      {primary && (
        <button
          type="button"
          onClick={primary.onClick}
          disabled={loading}
          title={switching && primary.strong ? `Pausa «${activeTask.description.slice(0, 60)}» y empieza esta` : undefined}
          className="text-sm font-medium rounded-lg px-3 py-1.5 whitespace-nowrap transition-colors disabled:opacity-50 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:border-primary-400 hover:text-primary-700 hover:bg-primary-50 dark:hover:bg-gray-700"
        >
          {loading ? '…' : primary.label}
        </button>
      )}
      <OverflowMenu items={menu} />
    </>
  )

  const comments = task._count?.comments ?? 0
  const files = task._count?.files ?? 0
  const progress = checklistProgress(task)

  return (
    <div className={`group flex items-start gap-3 px-4 py-3.5 transition-colors hover:bg-gray-50/70 dark:hover:bg-gray-800/60 ${loading ? 'opacity-60' : ''}`}>
      <div className="pt-0.5 flex-shrink-0">
        {future && seriesLabel
          ? <span className="w-5 h-5 flex items-center justify-center text-indigo-400" title="Recurrente"><Icon as={Repeat} size={16} /></span>
          : future
          ? <span className="w-5 h-5 flex items-center justify-center text-indigo-400" title="Programada">
              <svg viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4"><path fillRule="evenodd" d="M5.75 2a.75.75 0 0 1 .75.75V4h7V2.75a.75.75 0 0 1 1.5 0V4h.25A2.75 2.75 0 0 1 18 6.75v8.5A2.75 2.75 0 0 1 15.25 18H4.75A2.75 2.75 0 0 1 2 15.25v-8.5A2.75 2.75 0 0 1 4.75 4H5V2.75A.75.75 0 0 1 5.75 2Zm-1 5.5c-.69 0-1.25.56-1.25 1.25v6.5c0 .69.56 1.25 1.25 1.25h10.5c.69 0 1.25-.56 1.25-1.25v-6.5c0-.69-.56-1.25-1.25-1.25H4.75Z" clipRule="evenodd" /></svg>
            </span>
          : <StarButton task={task} onUpdate={onUpdate} />}
      </div>

      <div className="flex-1 min-w-0">
        <p
          onClick={() => onOpenComments?.(task)}
          className={`text-[15px] leading-snug whitespace-pre-wrap break-words text-gray-900 dark:text-gray-100 ${onOpenComments ? 'cursor-pointer hover:text-primary-700 dark:hover:text-primary-400' : ''}`}
        >
          {renderRichText(task.description, { members })}
        </p>

        {task.contentPiece && (
          <div className="mt-2">
            <TaskContentPieceLink task={task} />
          </div>
        )}

        <div className="flex items-center gap-x-2.5 gap-y-1 mt-1.5 flex-wrap text-xs text-gray-500 dark:text-gray-400">
          <Link to={`/proyectos/${task.project.id}`} className="font-medium text-gray-600 dark:text-gray-300 hover:text-primary-600 dark:hover:text-primary-400">
            {task.project.name}
          </Link>
          {future && seriesLabel && <span className="inline-flex items-center gap-1 font-medium text-indigo-600 dark:text-indigo-300"><Icon as={Repeat} size={13} />{seriesLabel}</span>}
          {future && seriesLabel && scheduledLabel && <span className="text-indigo-600 dark:text-indigo-300">Próxima: {scheduledLabel}</span>}
          {future && !seriesLabel && scheduledLabel && <span className="text-indigo-600 dark:text-indigo-300 capitalize">Aparece el {scheduledLabel}</span>}
          {isPaused && <span className="text-amber-700 dark:text-amber-400">Pausada · {fmtMins(activeMinutes(task))} trabajadas</span>}
          <DueDateBadge task={task} />
          {task.recurrenceId && !seriesLabel && <span className="inline-flex items-center gap-1" title="Tarea recurrente"><Icon as={Repeat} size={13} />Recurrente</span>}
          {task.createdByAgent && (
            <span className="inline-flex items-center gap-1" title="La creó un agente de IA">
              <Icon as={Bot} size={13} />{agentName(task.createdByAgent, task.createdByAgentName)}
            </span>
          )}
          {task.createdBy && (
            <span>
              De{' '}
              <UserLink userId={task.createdBy.id} className="hover:text-primary-600 dark:hover:text-primary-400">
                {task.createdBy.name.split(' ')[0]}
              </UserLink>
            </span>
          )}
          {task.createdAt && <span title={createdAtTitle(task.createdAt)}>Creada {fmtCreatedAt(task.createdAt)}</span>}
          {onOpenComments && comments > 0 && (
            <button type="button" onClick={() => onOpenComments(task)} className="inline-flex items-center gap-1 hover:text-primary-600 dark:hover:text-primary-400" title="Comentarios">
              <Icon as={MessageSquare} size={13} />{comments}
            </button>
          )}
          {onOpenComments && files > 0 && (
            <button type="button" onClick={() => onOpenComments(task)} className="inline-flex items-center gap-1 hover:text-primary-600 dark:hover:text-primary-400" title="Adjuntos">
              <Icon as={Paperclip} size={13} />{files}
            </button>
          )}
          {progress && (
            <button
              type="button"
              onClick={() => setShowChecklist(v => !v)}
              className={`inline-flex items-center gap-1 hover:underline ${checklistToneClass(progress)}`}
              title={showChecklist ? 'Ocultar subtareas' : 'Ver subtareas'}
            >
              <Icon as={ListChecks} size={13} />{progress.label}
            </button>
          )}
          {rewrite && <RewriteChip open={showRewrite} onToggle={() => setShowRewrite(v => !v)} />}
        </div>

        {rewrite && showRewrite && <RewriteSuggestionPanel suggestion={rewrite.suggestion} ctx={rewrite.ctx} />}

        {showChecklist && progress && (
          <TaskChecklist task={task} onUpdate={onUpdate} variant="compact" />
        )}

        {isBlocked && task.blockedReason && (
          <p className="mt-2 text-sm text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-900/20 rounded-lg px-3 py-2">
            <span className="font-medium">Bloqueada:</span> {task.blockedReason}
          </p>
        )}

        <div className="sm:hidden flex items-center justify-between gap-2 mt-2.5">{actions}</div>
      </div>

      <div className="hidden sm:flex items-center gap-1 flex-shrink-0">{actions}</div>

      {showDeleteConfirm && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={() => setShowDeleteConfirm(false)}>
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-sm p-6 flex flex-col gap-4" onClick={e => e.stopPropagation()}>
            <div className="flex flex-col gap-1">
              <h3 className="text-base font-bold text-gray-900 dark:text-white">Eliminar tarea{task.recurrenceId ? ' recurrente' : ''}</h3>
              <p className="text-sm text-gray-500 dark:text-gray-400 line-clamp-2">"{task.description}"</p>
            </div>
            {task.recurrenceId ? (
              <>
                <p className="text-sm text-gray-600 dark:text-gray-400">Es una tarea recurrente. ¿Qué querés eliminar?</p>
                <div className="flex flex-col gap-2">
                  <button onClick={() => handleDelete('one')} disabled={loading}
                    className="w-full bg-red-500 hover:bg-red-600 text-white rounded-xl py-2.5 text-sm font-medium transition-colors disabled:opacity-60">
                    Solo esta
                  </button>
                  <button onClick={() => handleDelete('series')} disabled={loading}
                    className="w-full border border-red-400 dark:border-red-700 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-xl py-2.5 text-sm font-medium transition-colors disabled:opacity-60">
                    Esta y todas las siguientes
                  </button>
                  <button onClick={() => setShowDeleteConfirm(false)} disabled={loading}
                    className="w-full border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700 rounded-xl py-2.5 text-sm font-medium transition-colors">
                    Cancelar
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="text-sm text-gray-600 dark:text-gray-400">Esta acción no se puede deshacer.</p>
                <div className="flex gap-3">
                  <button onClick={() => setShowDeleteConfirm(false)} disabled={loading}
                    className="flex-1 border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700 rounded-xl py-2.5 text-sm font-medium transition-colors">
                    Cancelar
                  </button>
                  <button onClick={() => handleDelete('one')} disabled={loading}
                    className="flex-1 bg-red-500 hover:bg-red-600 text-white rounded-xl py-2.5 text-sm font-medium transition-colors disabled:opacity-60">
                    {loading ? 'Eliminando...' : 'Eliminar'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {showDelegate && (
        <DelegateAgentModal task={task} agents={myAgents} onClose={() => setShowDelegate(false)} onDelegated={onDelegated} />
      )}
      {showSchedule && (
        <ScheduleTaskModal task={task} onClose={() => setShowSchedule(false)} onScheduled={onScheduled} />
      )}
      {showDelegatePerson && (
        <DelegatePersonModal task={task} onClose={() => setShowDelegatePerson(false)} onReassigned={onReassigned} />
      )}
      <ReasonModal
        open={showBlock}
        loading={loading}
        title="¿Qué te está frenando?"
        description="La tarea queda bloqueada con este motivo y avisamos al equipo del proyecto."
        placeholder="Ej. Falta que el cliente mande los accesos…"
        confirmLabel="Marcar como bloqueada"
        onCancel={() => setShowBlock(false)}
        onConfirm={reason => run(async () => {
          const { data } = await api.patch(`/tasks/${task.id}/block`, { reason })
          onUpdate(data)
          setShowBlock(false)
        })}
      />
    </div>
  )
}

export default memo(TaskCard)
