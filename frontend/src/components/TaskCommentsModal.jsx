import { useState, useEffect, useRef, useCallback } from 'react'
import api from '../api/client'
import { renderRichText } from '../utils/richText'
import { useAuth } from '../context/AuthContext'
import useMembers from '../hooks/useMembers'
import LoadingSpinner from './LoadingSpinner'
import { fmtMins, activeMinutes, completedDuration, checklistProgress } from '../utils/format'
import { avatarUrl } from '../utils/avatarUrl'
import UserLink from './UserLink'
import MessageReactionPicker from './chat/MessageReactionPicker'
import { groupReactions } from './chat/reactions'
import { useTaskFileUpload } from './taskFileUpload'
import TaskChecklist from './dashboard/TaskChecklist'
import TaskDueDateEditor from './dashboard/TaskDueDateEditor'
import ScheduleTaskModal, { canScheduleTask } from './dashboard/ScheduleTaskModal'
import { fmtBytes, iconFor } from '../lib/fileIcons'

// Miniatura de un adjunto: la liviana que generó el browser al subirlo a la
// Nube (`posterUrl`, ~40KB) y, si ese archivo es anterior a que existieran,
// el original — pero sólo cuando es una imagen; un video sin miniatura no
// tiene a qué caer y se queda con el ícono por tipo. Mismo criterio que
// ItemCard y las pantallas del portal.
function attachmentThumb(f) {
  return f.posterUrl || (f.mimeType?.startsWith('image/') ? f.url : null)
}
import { Eye, Paperclip, MessageSquare, SmilePlus, Bot, Play, CalendarClock } from 'lucide-react'
import { Icon } from './ui/Icon'
import { agentName } from '../hooks/useMyAgents'
import { STATUS_LABEL, STATUS_CLASS } from '../utils/taskStatus'
import { matchesSearch } from '../utils/textSearch'

function timeAgo(dateStr) {
  const diff = Math.floor((Date.now() - new Date(dateStr)) / 1000)
  if (diff < 60)    return 'hace un momento'
  if (diff < 3600)  return `hace ${Math.floor(diff / 60)} min`
  if (diff < 86400) return `hace ${Math.floor(diff / 3600)}h`
  return new Date(dateStr).toLocaleDateString('es-AR', { day: 'numeric', month: 'short' })
}

function fmtDate(iso) {
  if (!iso) return null
  return new Date(iso).toLocaleDateString('es-AR', {
    day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
    timeZone: 'America/Argentina/Buenos_Aires',
  })
}

export default function TaskCommentsModal({ task: taskProp, onClose, onCommentAdded, onTaskEdited, onTaskDeleted, onFollowChanged }) {
  const { user } = useAuth()
  // Lo que devolvió "Completar" se superpone a la tarea recibida: el modal pasa a
  // mostrarla completada sin depender de que quien lo abrió le pase la versión nueva
  // (lo abren 5 pantallas y no todas actualizan su copia).
  const [completedData, setCompletedData] = useState(null)
  // El checklist editado desde acá se superpone por el mismo motivo que `completedData`:
  // el modal lo abren varias pantallas y no todas refrescan su copia de la tarea. Al
  // padre se le avisa con onTaskEdited, que es lo que actualiza el badge "2/4" de su lista.
  const [localChecklist, setLocalChecklist] = useState(null)
  // Fecha límite cambiada desde acá (TaskDueDateEditor): mismo motivo que los dos de arriba.
  const [localDue, setLocalDue] = useState(undefined)
  const taskBase = completedData?.id === taskProp.id ? { ...taskProp, ...completedData } : taskProp
  const taskChecked = localChecklist ? { ...taskBase, checklist: localChecklist } : taskBase
  // "Programar para otro día" desde acá (ScheduleTaskModal): mismo motivo.
  const [localSchedule, setLocalSchedule] = useState(null)
  const taskDue = localDue !== undefined ? { ...taskChecked, dueDate: localDue } : taskChecked
  const task = localSchedule ? { ...taskDue, ...localSchedule } : taskDue
  const [comments, setComments]   = useState([])
  const [loading, setLoading]     = useState(true)
  const [text, setText]           = useState('')
  const [saving, setSaving]       = useState(false)
  const [error, setError]         = useState('')
  const bottomRef                 = useRef(null)
  const textareaRef               = useRef(null)
  const [reactingId, setReactingId] = useState(null)
  const [copiedId, setCopiedId]     = useState(false)

  // El número de tarea (`Task.id`) es la referencia con la que circula una tarea
  // fuera de la app: es lo que pide un agente cuando dice "mirá la tarea 29943" y
  // lo que encuentra el buscador global (Cmd/Ctrl+K) si se lo escribe. Por eso se
  // muestra en el detalle y se copia con un click.
  async function copyTaskId() {
    try {
      await navigator.clipboard.writeText(String(task.id))
      setCopiedId(true)
      setTimeout(() => setCopiedId(false), 1500)
    } catch { /* clipboard no disponible */ }
  }

  // @mention autocomplete — contra los miembros del workspace (cualquiera puede ser
  // mencionado en un comentario, sea o no del equipo del proyecto, mismo criterio que la
  // descripción de la tarea más abajo). `wsMembers` se declara unas líneas más abajo.
  const [mentionQuery, setMentionQuery]     = useState(null)  // null = inactive
  const [mentionStart, setMentionStart]     = useState(-1)
  const [mentionIdx, setMentionIdx]         = useState(0)

  // Edit state
  const [editing, setEditing]         = useState(false)
  const [editDesc, setEditDesc]       = useState(task.description)
  const [editSaving, setEditSaving]   = useState(false)
  const [editError, setEditError]     = useState('')
  const [currentDesc, setCurrentDesc] = useState(task.description)
  const editRef                       = useRef(null)

  // @mención al editar la descripción (contra los miembros del workspace, no solo del
  // proyecto — cualquiera puede ser mencionado y notificado, sea o no responsable).
  const [editMentionQuery, setEditMentionQuery] = useState(null) // null = inactivo
  const [editMentionStart, setEditMentionStart] = useState(-1)
  const [editMentionIdx, setEditMentionIdx]     = useState(0)

  // Edición de proyecto / responsable / fecha futura
  const [projects, setProjects]       = useState([])
  // Miembros del workspace vía el hook cacheado (no gated por `editing`): la
  // descripción necesita esta lista desde el primer render para poder
  // resolver @menciones a un perfil clickeable, no solo al entrar a editar.
  const { members: allWsMembers } = useMembers()
  const wsMembers = allWsMembers.filter(m => m.active)
  const [editProjectId, setEditProjectId]   = useState(String(task.project?.id ?? task.projectId ?? ''))
  const [editAssignee, setEditAssignee]     = useState(String(task.userId ?? ''))
  const [editSchedule, setEditSchedule]     = useState(task.scheduledFor || '')
  const [currentProject, setCurrentProject] = useState(task.project?.name || '')
  const todayStr = new Date().toLocaleDateString('en-CA')
  // Solo las tareas futuras one-off (no recurrentes) permiten editar la fecha
  const isFutureTask = !!task.scheduledFor && !task.recurrenceId

  // Cargar proyectos solo cuando se entra en modo edición (los miembros ya
  // están disponibles siempre vía useMembers, arriba).
  useEffect(() => {
    if (!editing || projects.length) return
    api.get('/projects').then(r => setProjects(r.data)).catch(() => {})
  }, [editing, projects.length])

  const editMentionMatches = editMentionQuery !== null
    ? wsMembers.filter(m => matchesSearch(m.name, editMentionQuery))
    : []

  const mentionMatches = mentionQuery !== null
    ? wsMembers.filter(m => matchesSearch(m.name, mentionQuery))
    : []

  const selectEditMention = useCallback((member) => {
    const cursorPos = editRef.current?.selectionStart ?? editDesc.length
    const before = editDesc.slice(0, editMentionStart)
    const after  = editDesc.slice(cursorPos)
    const newText = `${before}@${member.name} ${after}`
    setEditDesc(newText)
    setEditMentionQuery(null)
    setEditMentionStart(-1)
    const newCursor = editMentionStart + member.name.length + 2
    setTimeout(() => {
      editRef.current?.focus()
      editRef.current?.setSelectionRange(newCursor, newCursor)
    }, 0)
  }, [editDesc, editMentionStart])

  function handleEditDescChange(e) {
    const val = e.target.value
    const pos = e.target.selectionStart
    setEditDesc(val)
    const before = val.slice(0, pos)
    const atIdx  = before.lastIndexOf('@')
    if (atIdx !== -1) {
      const afterAt = before.slice(atIdx + 1)
      if (!afterAt.includes(' ') && !afterAt.includes('\n')) {
        setEditMentionQuery(afterAt)
        setEditMentionStart(atIdx)
        setEditMentionIdx(0)
        return
      }
    }
    setEditMentionQuery(null)
    setEditMentionStart(-1)
  }

  // Equipo del proyecto seleccionado vs resto del workspace (etiqueta, no barrera)
  const projectMemberIds = new Set(
    (projects.find(p => String(p.id) === editProjectId)?.members ?? []).map(pm => pm.user.id)
  )
  const teamOptions  = wsMembers.filter(m => projectMemberIds.has(m.id))
  const otherOptions = wsMembers.filter(m => !projectMemberIds.has(m.id))

  // Delete state
  const [deleteConfirm, setDeleteConfirm] = useState(false)
  const [deleting, setDeleting]           = useState(false)
  const [deleteError, setDeleteError]     = useState('')

  // Admin/owner del workspace, dueño de la tarea, o quien la delegó (creador). Mismo
  // criterio que editTask en el backend (antes el backend no dejaba a quien delegó).
  const canEdit = user && (user.isAdmin || user.id === task.userId || user.id === task.createdById)

  // Quién la creó, siempre. `createdById` solo se guarda cuando alguien la crea para
  // OTRA persona (null = la creó su responsable), y `createdByAgent`/`createdByAgentName`
  // marcan que la creó un agente vía MCP — en nombre de `createdBy` si la delegó, o de
  // la persona responsable si no. El nombre declarado sobrevive aunque el token se borre.
  function renderCreator() {
    const linkClass = 'font-medium hover:text-primary-600 dark:hover:text-primary-400'
    const ownerId = task.createdBy?.id ?? task.userId
    const ownerName = task.createdBy?.name ?? task.user?.name ?? allWsMembers.find(m => m.id === task.userId)?.name
    const isMe = user && ownerId === user.id
    const person = isMe
      ? <span className="font-medium">vos</span>
      : ownerName ? <UserLink userId={ownerId} className={linkClass}>{ownerName}</UserLink> : null
    if (task.createdByAgent || task.createdByAgentName) {
      return (
        <span className="text-gray-500 dark:text-gray-400"> por <span className="inline-flex items-center gap-1 font-medium text-sky-700 dark:text-sky-300 align-bottom"><Icon as={Bot} size={12} />{agentName(task.createdByAgent, task.createdByAgentName)}</span>
          {person && <>{isMe ? ', tu agente de IA' : <>, agente de IA de {person}</>}</>}
        </span>
      )
    }
    return person ? <span className="text-gray-500 dark:text-gray-400"> por {person}</span> : null
  }

  // Completar desde el detalle — pensado para la tarea que buscás por número (Cmd+K)
  // en vez de rastrearla en el Dashboard. Solo el responsable (el backend responde 404
  // a cualquier otro). Pendiente y pausada se completan directo, sin pasar por "en
  // curso", así no se pausa la tarea que tengas activa; la pendiente pide antes una
  // duración opcional porque no tiene tiempo registrado. Bloqueada: primero se desbloquea.
  const canComplete = !!user && user.id === task.userId && ['PENDING', 'PAUSED', 'IN_PROGRESS'].includes(task.status)
  const [scheduleOpen, setScheduleOpen]     = useState(false) // "Programar para otro día"
  const [completeOpen, setCompleteOpen]     = useState(false) // formulario de duración (solo PENDING)
  const [completeHours, setCompleteHours]   = useState('')
  const [completeMins, setCompleteMins]     = useState('')
  const [completeSaving, setCompleteSaving] = useState(false)
  const [completeError, setCompleteError]   = useState('')

  // El checklist se pide al abrir el detalle en vez de confiar en `task.checklist`: el
  // modal lo abren varias pantallas y solo el Dashboard arma un include que lo trae.
  useEffect(() => {
    api.get(`/tasks/${taskProp.id}/checklist`)
      .then(r => setLocalChecklist(r.data))
      .catch(() => {})
  }, [taskProp.id])

  function handleChecklistUpdate(updated) {
    setLocalChecklist(updated.checklist)
    onTaskEdited?.(updated)
  }

  async function handleComplete() {
    if (completeSaving) return
    // Subtareas sin tildar: avisa, no bloquea (mismo criterio que NowCard — un checklist
    // que impide cerrar la tarea se vuelve un trámite y se deja de usar).
    const p = checklistProgress(task)
    if (p && !p.complete) {
      const left = p.total - p.done
      if (!window.confirm(`Queda${left === 1 ? '' : 'n'} ${left} subtarea${left === 1 ? '' : 's'} sin tildar. ¿Completar la tarea igual?`)) return
    }
    let body
    if (task.status === 'PENDING') {
      const h = completeHours.trim() === '' ? 0 : Number(completeHours)
      const m = completeMins.trim() === '' ? 0 : Number(completeMins)
      if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || m < 0) {
        setCompleteError('La duración tiene que ser en horas y minutos enteros.')
        return
      }
      const total = h * 60 + m
      if (total > 1440) { setCompleteError('La duración no puede superar 24 horas.'); return }
      if (completeHours.trim() !== '' || completeMins.trim() !== '') body = { minutes: total }
    }
    setCompleteSaving(true)
    setCompleteError('')
    try {
      const { data } = await api.patch(`/tasks/${task.id}/complete`, body)
      setCompletedData(data)
      setCompleteOpen(false)
      // Mismo evento con el que el modal global ya avisa ediciones: el Dashboard, la
      // ficha del proyecto y el Calendario lo escuchan y recargan sus listas.
      window.dispatchEvent(new CustomEvent('bliss:task-created', { detail: data }))
    } catch (err) {
      setCompleteError(err.response?.data?.error || 'No se pudo completar la tarea.')
    } finally {
      setCompleteSaving(false)
    }
  }

  // Seguimiento de la tarea
  const [following, setFollowing]       = useState(null)  // null = aún cargando
  const [followSaving, setFollowSaving] = useState(false)

  useEffect(() => {
    api.get(`/tasks/${task.id}/follow`)
      .then(r => setFollowing(!!r.data.following))
      .catch(() => setFollowing(false))
  }, [task.id])

  async function handleToggleFollow() {
    if (followSaving || following === null) return
    setFollowSaving(true)
    const next = !following
    setFollowing(next)  // optimista
    try {
      if (next) await api.post(`/tasks/${task.id}/follow`)
      else      await api.delete(`/tasks/${task.id}/follow`)
      onFollowChanged?.(task.id, next)
    } catch {
      setFollowing(!next)  // revertir
    } finally {
      setFollowSaving(false)
    }
  }

  useEffect(() => {
    api.get(`/tasks/${task.id}/comments`)
      .then(r => setComments(r.data))
      .finally(() => setLoading(false))
  }, [task.id])

  // Adjuntos — se suben directo al repositorio de Archivos del proyecto
  // (carpeta "Tareas / <mes> / <tarea>" resuelta sola por el backend, ver
  // taskFileUpload.js) y quedan linkeados a la tarea.
  const [attachments, setAttachments] = useState([])
  const [attError, setAttError]       = useState('')
  const [lightbox, setLightbox]       = useState(null)
  const fileInputRef = useRef(null)

  useEffect(() => {
    api.get(`/tasks/${task.id}/attachments`).then(r => setAttachments(r.data)).catch(() => {})
  }, [task.id])

  const { queue: uploadQueue, handleFiles: handleFilesSelected } = useTaskFileUpload({
    taskId: task.id,
    onUploaded: (fileRow) => setAttachments(prev => [...prev, fileRow]),
  })

  function handlePickFiles(e) {
    if (e.target.files?.length) { setAttError(''); handleFilesSelected(e.target.files) }
    e.target.value = ''
  }

  // URL firmada de R2 de vida corta, igual que la Nube del proyecto (de donde
  // estos adjuntos salen, literalmente: son ProjectFile): la descarga la hace
  // el navegador, con su propia barra de progreso y sin dejar el archivo
  // entero en la RAM de la pestaña. El <a> no lleva `download` porque
  // cross-origin se ignora — el nombre viaja firmado en el Content-Disposition.
  async function handleDownloadAttachment(item) {
    try {
      const { data } = await api.get(`/projects/${item.projectId}/files/${item.id}/signed-url`)
      const a = document.createElement('a')
      a.href = data.url
      a.rel = 'noopener'
      document.body.appendChild(a)
      a.click()
      a.remove()
    } catch {
      setAttError('No se pudo descargar el archivo')
    }
  }

  // Click en la miniatura: una imagen va al lightbox con el ORIGINAL (no la
  // miniatura reducida), un video se abre en una pestaña nueva con la URL
  // firmada — R2 sirve `Range`, así que arranca sin bajar el archivo entero.
  // La pestaña se abre sincrónicamente dentro del gesto del click o el
  // navegador la bloquea como popup.
  function handleOpenAttachment(item) {
    if (item.mimeType?.startsWith('image/')) { setLightbox(item.url); return }
    const win = window.open('', '_blank')
    ;(async () => {
      try {
        const { data } = await api.get(`/projects/${item.projectId}/files/${item.id}/signed-url?inline=1`)
        if (win) win.location.href = data.url
        else setAttError('El navegador bloqueó la ventana de vista previa')
      } catch {
        if (win) win.close()
        setAttError('No se pudo abrir la vista previa')
      }
    })()
  }

  async function handleRemoveAttachment(item) {
    try {
      await api.delete(`/tasks/${task.id}/attachments/${item.id}`)
      setAttachments(prev => prev.filter(f => f.id !== item.id))
    } catch {
      setAttError('No se pudo quitar el adjunto')
    }
  }


  const selectMention = useCallback((member) => {
    const cursorPos = textareaRef.current?.selectionStart ?? text.length
    const before = text.slice(0, mentionStart)
    const after  = text.slice(cursorPos)
    const newText = `${before}@${member.name} ${after}`
    setText(newText)
    setMentionQuery(null)
    setMentionStart(-1)
    const newCursor = mentionStart + member.name.length + 2
    setTimeout(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(newCursor, newCursor)
    }, 0)
  }, [text, mentionStart])

  // El modal abre arriba (la tarea y sus subtareas): solo baja al final cuando se suma un
  // comentario después de la carga inicial (el que acaba de mandar la persona). Con un único
  // scroll para todo, bajar al cargar escondía la tarea.
  const prevCommentCount = useRef(null)
  useEffect(() => {
    if (loading) return
    if (prevCommentCount.current !== null && comments.length > prevCommentCount.current) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
    prevCommentCount.current = comments.length
  }, [loading, comments.length])

  useEffect(() => {
    if (editing) editRef.current?.focus()
  }, [editing])

  async function handleSubmit() {
    if (!text.trim() || saving) return
    setSaving(true)
    setError('')
    try {
      const { data } = await api.post(`/tasks/${task.id}/comments`, { text: text.trim() })
      const newComments = [...comments, data]
      setComments(newComments)
      setText('')
      onCommentAdded?.(newComments.length)
    } catch (err) {
      setError(err.response?.data?.error || 'Error al enviar el comentario')
    } finally {
      setSaving(false)
      textareaRef.current?.focus()
    }
  }

  async function handleToggleReaction(comment, emoji) {
    setReactingId(null)
    try {
      const { data } = await api.post(`/tasks/${task.id}/comments/${comment.id}/reactions`, { emoji })
      setComments(cs => cs.map(c => c.id === comment.id ? data : c))
    } catch {
      // best-effort: sin feedback visual si falla, mismo criterio que el resto de acciones optimistas del chat
    }
  }

  async function handleSaveEdit() {
    if (!editDesc.trim() || editSaving) return
    if (isFutureTask && editSchedule && editSchedule <= todayStr) {
      setEditError('La fecha debe ser posterior a hoy.')
      return
    }
    setEditSaving(true)
    setEditError('')
    try {
      const body = { description: editDesc.trim() }
      if (editProjectId) body.projectId = editProjectId
      if (editAssignee) body.targetUserId = editAssignee
      if (isFutureTask && editSchedule) body.scheduledFor = editSchedule
      const { data } = await api.patch(`/tasks/${task.id}`, body)
      setCurrentDesc(data.description)
      setCurrentProject(data.project?.name || '')
      setEditing(false)
      onTaskEdited?.(data)
    } catch (err) {
      setEditError(err.response?.data?.error || 'Error al guardar')
    } finally {
      setEditSaving(false)
    }
  }

  async function handleDelete() {
    if (deleting) return
    setDeleting(true)
    setDeleteError('')
    try {
      await api.delete(`/tasks/${task.id}`)
      onTaskDeleted?.(task.id)
      onClose()
    } catch (err) {
      setDeleteError(err.response?.data?.error || 'Error al eliminar la tarea')
      setDeleting(false)
    }
  }

  function handleTextChange(e) {
    const val = e.target.value
    const pos = e.target.selectionStart
    setText(val)
    // Detect if cursor is inside a @mention being typed
    const before = val.slice(0, pos)
    const atIdx  = before.lastIndexOf('@')
    if (atIdx !== -1) {
      const afterAt = before.slice(atIdx + 1)
      if (!afterAt.includes(' ') && !afterAt.includes('\n')) {
        setMentionQuery(afterAt)
        setMentionStart(atIdx)
        setMentionIdx(0)
        return
      }
    }
    setMentionQuery(null)
    setMentionStart(-1)
  }

  function handleKeyDown(e) {
    if (mentionQuery !== null && mentionMatches.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setMentionIdx(i => Math.min(i + 1, mentionMatches.length - 1))
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setMentionIdx(i => Math.max(i - 1, 0))
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        selectMention(mentionMatches[mentionIdx])
        return
      }
      if (e.key === 'Escape') {
        setMentionQuery(null)
        return
      }
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      handleSubmit()
    }
  }

  function handleEditKeyDown(e) {
    if (editMentionQuery !== null && editMentionMatches.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setEditMentionIdx(i => Math.min(i + 1, editMentionMatches.length - 1)); return }
      if (e.key === 'ArrowUp')   { e.preventDefault(); setEditMentionIdx(i => Math.max(i - 1, 0)); return }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); selectEditMention(editMentionMatches[editMentionIdx]); return }
      if (e.key === 'Escape') { setEditMentionQuery(null); return }
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      handleSaveEdit()
    }
    if (e.key === 'Escape') {
      setEditing(false)
      setEditDesc(currentDesc)
      setEditError('')
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm px-4"
      onClick={e => { if (e.target === e.currentTarget) onClose() }}
    >
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl w-full max-w-lg max-h-[85vh] flex flex-col">

        {/* Header + Body comparten UN solo scroll; el Footer (caja de comentario) queda fijo abajo.
            Con scrolls separados, una descripción larga y muchas subtareas se repartían el 85vh y a
            cada zona le quedaba un hueco chico (o quedaba cortada sin forma de llegar). */}
        <div className="flex-1 min-h-0 overflow-y-auto">

        {/* Header */}
        <div className="px-5 pt-5 pb-4 border-b border-gray-100 dark:border-gray-700">
          <div className="flex items-start justify-between gap-3 mb-3">
            <div className="flex items-center gap-2 min-w-0">
              <p className="text-xs text-gray-400 dark:text-gray-500 truncate">{currentProject}</p>
              <button
                type="button"
                onClick={copyTaskId}
                title="Copiar el número de la tarea"
                className="flex-shrink-0 text-xs font-mono px-1.5 py-0.5 rounded-md bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-600 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
              >
                {copiedId ? '¡Copiado!' : `#${task.id}`}
              </button>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0 -mt-1">
              {canComplete && !completeOpen && (
                <button
                  type="button"
                  onClick={() => (task.status === 'PENDING' ? setCompleteOpen(true) : handleComplete())}
                  disabled={completeSaving}
                  title={task.status === 'PENDING' ? 'Marcarla como hecha sin haberla iniciado' : 'Completar la tarea'}
                  className="text-xs font-medium px-2.5 py-1 rounded-full bg-green-600 text-white hover:bg-green-700 transition-colors disabled:opacity-50"
                >
                  {completeSaving ? 'Completando…' : 'Completar'}
                </button>
              )}
              {/* Seguir tarea: notifica al seguidor cuando se completa o se comenta */}
              <button
                onClick={handleToggleFollow}
                disabled={following === null || followSaving}
                title={following ? 'Dejar de seguir esta tarea' : 'Seguir esta tarea (te avisa si se completa o comenta)'}
                className={`flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-full transition-colors disabled:opacity-50 ${
                  following
                    ? 'bg-primary-100 dark:bg-primary-900/30 text-primary-700 dark:text-primary-400'
                    : 'bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-600'
                }`}
              >
                <Icon as={Eye} size={13} />
                {following ? 'Siguiendo' : 'Seguir'}
              </button>
              <button
                onClick={onClose}
                className="text-2xl text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 leading-none"
              >
                ×
              </button>
            </div>
          </div>

          {/* Completar una pendiente: duración opcional (no tiene tiempo registrado) */}
          {completeOpen && (
            <div className="mb-3 rounded-xl border border-green-200 dark:border-green-900 bg-green-50 dark:bg-green-900/20 px-3 py-2.5">
              <p className="text-xs font-medium text-green-800 dark:text-green-300">¿Cuánto te llevó? <span className="font-normal text-green-700/70 dark:text-green-400/70">(opcional)</span></p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300">
                  <input
                    type="number" min="0" max="24" inputMode="numeric" aria-label="Horas"
                    value={completeHours} onChange={e => setCompleteHours(e.target.value)}
                    className="w-14 px-2 py-1 rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-100 text-sm"
                  />
                  h
                </label>
                <label className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300">
                  <input
                    type="number" min="0" max="59" inputMode="numeric" aria-label="Minutos"
                    value={completeMins} onChange={e => setCompleteMins(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') handleComplete() }}
                    className="w-14 px-2 py-1 rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-100 text-sm"
                  />
                  min
                </label>
                <button
                  type="button" onClick={handleComplete} disabled={completeSaving}
                  className="text-xs font-medium px-3 py-1.5 rounded-lg bg-green-600 text-white hover:bg-green-700 transition-colors disabled:opacity-50"
                >
                  {completeSaving ? 'Completando…' : 'Completar'}
                </button>
                <button
                  type="button" onClick={() => { setCompleteOpen(false); setCompleteError('') }}
                  className="text-xs px-2 py-1.5 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}
          {completeError && <p className="mb-2 text-xs text-red-500">{completeError}</p>}

          {/* Descripción editable */}
          {editing ? (
            <div className="space-y-2">
              <div className="relative">
                <textarea
                  ref={editRef}
                  rows={3}
                  value={editDesc}
                  onChange={handleEditDescChange}
                  onKeyDown={handleEditKeyDown}
                  placeholder="Usá @ para mencionar a alguien"
                  className="w-full text-sm px-3 py-2 rounded-xl border border-primary-300 dark:border-primary-600 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-400 resize-none"
                />
                {editMentionQuery !== null && editMentionMatches.length > 0 && (
                  <div className="absolute z-10 mt-1 left-0 right-0 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 rounded-xl shadow-lg overflow-hidden">
                    {editMentionMatches.map((m, i) => (
                      <button
                        key={m.id}
                        type="button"
                        onMouseDown={e => { e.preventDefault(); selectEditMention(m) }}
                        className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm text-left transition-colors ${i === editMentionIdx ? 'bg-primary-50 dark:bg-primary-900/30' : 'hover:bg-gray-50 dark:hover:bg-gray-700'}`}
                      >
                        <img
                          src={avatarUrl(m.avatar)}
                          alt={m.name}
                          className="w-6 h-6 rounded-full object-cover border border-gray-200 dark:border-gray-600 flex-shrink-0"
                        />
                        <span className="text-gray-800 dark:text-gray-200 font-medium">{m.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Proyecto — no editable en tareas completadas (reescribiría horas históricas) */}
              {task.status === 'COMPLETED' ? (
                <p className="text-xs text-gray-400 dark:text-gray-500">
                  El proyecto y el responsable no se pueden cambiar en una tarea completada.
                </p>
              ) : (
              <div>
                <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Proyecto</label>
                <select
                  value={editProjectId}
                  onChange={e => setEditProjectId(e.target.value)}
                  className="w-full text-sm px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-400"
                >
                  {projects.map(p => <option key={p.id} value={String(p.id)}>{p.name}</option>)}
                </select>
              </div>
              )}

              {/* Responsable */}
              {task.status !== 'COMPLETED' && wsMembers.length > 1 && (
                <div>
                  <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Responsable</label>
                  <select
                    value={editAssignee}
                    onChange={e => setEditAssignee(e.target.value)}
                    className="w-full text-sm px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-400"
                  >
                    {teamOptions.length > 0 && (
                      <optgroup label="Equipo del proyecto">
                        {teamOptions.map(u => (
                          <option key={u.id} value={String(u.id)}>{u.name}{String(u.id) === String(user?.id) ? ' (yo)' : ''}</option>
                        ))}
                      </optgroup>
                    )}
                    {otherOptions.length > 0 && (
                      <optgroup label="Otros del workspace">
                        {otherOptions.map(u => (
                          <option key={u.id} value={String(u.id)}>{u.name}{String(u.id) === String(user?.id) ? ' (yo)' : ''}</option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </div>
              )}

              {/* Fecha programada (solo tareas futuras one-off) */}
              {isFutureTask && (
                <div>
                  <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Aparece el día</label>
                  <input
                    type="date"
                    min={todayStr}
                    value={editSchedule}
                    onChange={e => setEditSchedule(e.target.value)}
                    className="w-full text-sm px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-400"
                  />
                </div>
              )}

              {editError && <p className="text-xs text-red-500">{editError}</p>}
              <div className="flex items-center gap-2">
                <button
                  onClick={handleSaveEdit}
                  disabled={editSaving || !editDesc.trim()}
                  className="text-xs px-3 py-1.5 bg-primary-600 hover:bg-primary-700 disabled:opacity-50 text-white rounded-lg font-medium transition-colors"
                >
                  {editSaving ? 'Guardando...' : 'Guardar'}
                </button>
                <button
                  onClick={() => {
                    setEditing(false); setEditDesc(currentDesc); setEditError('')
                    setEditProjectId(String(task.project?.id ?? task.projectId ?? ''))
                    setEditAssignee(String(task.userId ?? ''))
                    setEditSchedule(task.scheduledFor || '')
                  }}
                  className="text-xs px-3 py-1.5 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
                >
                  Cancelar
                </button>
                <span className="text-xs text-gray-400 dark:text-gray-500 ml-auto">Ctrl+Enter para guardar</span>
              </div>
            </div>
          ) : (
            <div className="group flex items-start gap-2">
              <p className="text-sm font-medium text-gray-800 dark:text-gray-200 leading-snug flex-1 min-w-0 whitespace-pre-wrap break-words max-h-[35vh] overflow-y-auto pr-1">
                {renderRichText(currentDesc, { members: wsMembers })}
              </p>
              {canEdit && (
                <div className="flex items-center gap-1 flex-shrink-0">
                  <button
                    onClick={() => {
                      setEditDesc(currentDesc); setEditing(true)
                      setEditProjectId(String(task.project?.id ?? task.projectId ?? ''))
                      setEditAssignee(String(task.userId ?? ''))
                      setEditSchedule(task.scheduledFor || '')
                    }}
                    title="Editar tarea"
                    className="opacity-0 group-hover:opacity-100 p-1 text-gray-400 hover:text-primary-600 dark:hover:text-primary-400 transition-all rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5">
                      <path d="M2.695 14.763l-1.262 3.154a.5.5 0 00.65.65l3.155-1.262a4 4 0 001.343-.885L17.5 5.5a2.121 2.121 0 00-3-3L3.58 13.42a4 4 0 00-.885 1.343z" />
                    </svg>
                  </button>
                  <button
                    onClick={() => { setDeleteConfirm(true); setDeleteError('') }}
                    title="Eliminar tarea"
                    className="opacity-0 group-hover:opacity-100 p-1 text-gray-400 hover:text-red-600 dark:hover:text-red-400 transition-all rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5">
                      <path fillRule="evenodd" d="M8.75 1A2.75 2.75 0 0 0 6 3.75v.443c-.795.077-1.584.176-2.365.298a.75.75 0 1 0 .23 1.482l.149-.022.841 10.518A2.75 2.75 0 0 0 7.596 19h4.807a2.75 2.75 0 0 0 2.742-2.53l.841-10.52.149.023a.75.75 0 0 0 .23-1.482A41.03 41.03 0 0 0 14 3.193V3.75A2.75 2.75 0 0 0 11.25 1h-2.5ZM10 4c.84 0 1.673.025 2.5.075V3.75c0-.69-.56-1.25-1.25-1.25h-2.5c-.69 0-1.25.56-1.25 1.25v.325C8.327 4.025 9.16 4 10 4ZM8.58 7.72a.75.75 0 0 0-1.5.06l.3 7.5a.75.75 0 1 0 1.5-.06l-.3-7.5Zm4.34.06a.75.75 0 1 0-1.5-.06l-.3 7.5a.75.75 0 1 0 1.5.06l.3-7.5Z" clipRule="evenodd" />
                    </svg>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Confirmación de borrado */}
          {deleteConfirm && (
            <div className="mt-3 p-3 rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800/50">
              <p className="text-xs text-red-700 dark:text-red-300 mb-2">¿Eliminar esta tarea? No se puede deshacer.</p>
              {deleteError && <p className="text-xs text-red-500 mb-2">{deleteError}</p>}
              <div className="flex items-center gap-2">
                <button
                  onClick={handleDelete}
                  disabled={deleting}
                  className="text-xs px-3 py-1.5 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white rounded-lg font-medium transition-colors"
                >
                  {deleting ? 'Eliminando...' : 'Sí, eliminar'}
                </button>
                <button
                  onClick={() => { setDeleteConfirm(false); setDeleteError('') }}
                  className="text-xs px-3 py-1.5 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}

          {/* Metadatos */}
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5">
            {/* Estado */}
            <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${STATUS_CLASS[task.status]}`}>
              {STATUS_LABEL[task.status]}
            </span>

            {/* Tiempo trabajado / duración */}
            {task.status === 'IN_PROGRESS' && task.startedAt && (
              <span className="text-xs text-blue-500">{fmtMins(activeMinutes(task))} en curso</span>
            )}
            {task.status === 'PAUSED' && (
              <span className="text-xs text-yellow-600">{fmtMins(activeMinutes(task))} trabajadas</span>
            )}
            {task.status === 'COMPLETED' && completedDuration(task) && (
              <span className="text-xs text-green-600">{completedDuration(task)} trabajadas</span>
            )}
            {task.status === 'BLOCKED' && task.blockedReason && (
              <span className="text-xs text-red-500">Motivo: {task.blockedReason}</span>
            )}
          </div>

          {/* Creación y asignación */}
          <div className="mt-2 space-y-0.5">
            {task.createdAt && (
              <p className="text-xs text-gray-400 dark:text-gray-500">
                Creada el {fmtDate(task.createdAt)}
                {renderCreator()}
              </p>
            )}
            {task.completedAt && (
              <p className="text-xs text-gray-400 dark:text-gray-500">
                Completada el {fmtDate(task.completedAt)}
              </p>
            )}
            {/* Cuándo la hago — "Programar para otro día" (ScheduleTaskModal): solo el responsable */}
            {canScheduleTask(task, user?.id) && (
              <p className="text-xs text-gray-400 dark:text-gray-500 flex items-center gap-1.5 flex-wrap">
                <Icon as={CalendarClock} size={12} />
                <span>
                  {task.scheduledFor && task.scheduledFor > todayStr
                    ? `Aparece el ${new Date(`${task.scheduledFor}T12:00:00`).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' })}`
                    : 'La hacés hoy'}
                </span>
                <button type="button" onClick={() => setScheduleOpen(true)}
                  className="font-medium text-primary-600 dark:text-primary-400 hover:underline">
                  {task.scheduledFor && task.scheduledFor > todayStr ? 'Cambiar' : 'Programar para otro día'}
                </button>
              </p>
            )}
            {scheduleOpen && (
              <ScheduleTaskModal task={task} onClose={() => setScheduleOpen(false)} onScheduled={data => { setLocalSchedule({ scheduledFor: data.scheduledFor, starred: data.starred, isBacklog: data.isBacklog }); onTaskEdited?.(data) }} />
            )}
            {/* Fecha límite — endpoint propio, también para quien delegó la tarea */}
            <TaskDueDateEditor task={task} onSaved={data => { setLocalDue(data.dueDate ?? null); onTaskEdited?.(data) }} />
          </div>

          {/* Subtareas (checklist) — ver TaskChecklist.jsx: no son Task, son texto + tilde */}
          <div className="mt-4">
            <TaskChecklist task={task} onUpdate={handleChecklistUpdate} withTemplates />
          </div>

          {/* Adjuntos — viven en Archivos del proyecto, solo se linkean acá */}
          <div className="mt-4">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wide">
                Adjuntos
              </p>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="text-xs font-medium text-primary-600 dark:text-primary-400 hover:text-primary-700 dark:hover:text-primary-300 inline-flex items-center gap-1"
              >
                <Icon as={Paperclip} size={13} />Adjuntar archivo
              </button>
              <input ref={fileInputRef} type="file" multiple className="hidden" onChange={handlePickFiles} />
            </div>
            {attError && <p className="text-xs text-red-500 mt-1">{attError}</p>}
            {(attachments.length > 0 || uploadQueue.length > 0) && (
              <div className="mt-1.5 space-y-1">
                {attachments.map(f => (
                  <div key={f.id} className="group flex items-center gap-2 text-sm px-2 py-1 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700">
                    {attachmentThumb(f) ? (
                      <button
                        type="button"
                        onClick={() => handleOpenAttachment(f)}
                        title={f.mimeType?.startsWith('video/') ? 'Ver video' : 'Ver imagen'}
                        className="flex-shrink-0 relative"
                      >
                        <img
                          src={attachmentThumb(f)}
                          alt={f.name}
                          loading="lazy"
                          className="w-14 h-14 rounded-lg object-cover border border-gray-200 dark:border-gray-600"
                        />
                        {f.mimeType?.startsWith('video/') && (
                          <span className="absolute inset-0 flex items-center justify-center bg-black/25 rounded-lg">
                            <Icon as={Play} size={18} className="text-white drop-shadow" />
                          </span>
                        )}
                      </button>
                    ) : (
                      <Icon as={iconFor(f.mimeType)} size={15} className="text-gray-400 flex-shrink-0" />
                    )}
                    <button
                      type="button"
                      onClick={() => handleDownloadAttachment(f)}
                      title="Descargar"
                      className="flex-1 min-w-0 text-left truncate text-gray-700 dark:text-gray-300 hover:text-primary-600 dark:hover:text-primary-400"
                    >
                      {f.name}
                    </button>
                    <span className="flex-shrink-0 text-xs text-gray-400 dark:text-gray-500">{fmtBytes(f.sizeBytes)}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveAttachment(f)}
                      title="Quitar de la tarea (el archivo sigue en Archivos del proyecto)"
                      className="flex-shrink-0 opacity-0 group-hover:opacity-100 text-gray-400 hover:text-red-500 transition-opacity"
                    >
                      ×
                    </button>
                  </div>
                ))}
                {uploadQueue.map(item => (
                  <div key={item.id} className="flex items-center gap-2 text-sm px-2 py-1 rounded-lg">
                    {/* La miniatura ya existe cuando arranca el PUT, así que se
                        ve el frame del video mientras sube. */}
                    {item.previewUrl ? (
                      <img src={item.previewUrl} alt="" className="w-8 h-8 rounded object-cover shrink-0 border border-gray-200 dark:border-gray-600" />
                    ) : (
                      <Icon as={Paperclip} size={14} className="text-gray-400" />
                    )}
                    <span className="flex-1 min-w-0 truncate text-gray-500 dark:text-gray-400">{item.name}</span>
                    <span className="flex-shrink-0 text-xs text-gray-400 dark:text-gray-500">
                      {item.status === 'error' ? (item.error || 'Error')
                        : item.status === 'thumbnail' ? 'Generando miniatura…'
                        : item.status === 'confirming' ? 'Confirmando…'
                        : `${item.progress}%`}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <p className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wide mt-4">
            Comentarios
          </p>
        </div>

        {/* Body */}
        <div className="px-5 py-4 space-y-4">
          {loading && <LoadingSpinner size="sm" className="py-6" />}
          {!loading && comments.length === 0 && (
            <div className="text-center py-8">
              <Icon as={MessageSquare} size={24} strokeWidth={1.5} className="mx-auto mb-2 text-gray-300 dark:text-gray-600" />
              <p className="text-sm text-gray-400 dark:text-gray-500">Sin comentarios todavía. Sé el primero.</p>
            </div>
          )}
          {comments.map(c => (
            <div key={c.id} className="group flex items-start gap-3">
              <UserLink userId={c.user.id} className="flex-shrink-0 mt-0.5">
                <img
                  src={avatarUrl(c.user.avatar)}
                  alt={c.user.name}
                  className="w-7 h-7 rounded-full object-cover border border-gray-200 dark:border-gray-600 hover:opacity-90 transition-opacity"
                />
              </UserLink>
              <div className="flex-1 min-w-0">
                <div className="flex items-baseline gap-2 flex-wrap">
                  <UserLink userId={c.user.id} className="text-xs font-semibold text-gray-800 dark:text-gray-200 hover:text-primary-600 dark:hover:text-primary-400">{c.user.name}</UserLink>
                  {c.agent && (
                    <span className="inline-flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400" title="Lo escribió un agente de IA en nombre de esta persona">
                      <Icon as={Bot} size={12} />vía {agentName(c.agent, c.agentName)}
                    </span>
                  )}
                  <span className="text-xs text-gray-400 dark:text-gray-500">{timeAgo(c.createdAt)}</span>
                </div>
                <p className="text-sm text-gray-700 dark:text-gray-300 leading-snug mt-0.5 whitespace-pre-wrap break-words">
                  {renderRichText(c.content, { members: wsMembers })}
                </p>
                {groupReactions(c.reactions, user?.id).length > 0 && (
                  <div className="flex flex-wrap gap-1 mt-1">
                    {groupReactions(c.reactions, user?.id).map(g => (
                      <button
                        key={g.emoji}
                        type="button"
                        onClick={() => handleToggleReaction(c, g.emoji)}
                        title={g.names.join(', ')}
                        className={`flex items-center gap-1 px-1.5 py-0.5 rounded-full text-xs border transition-colors ${
                          g.reacted
                            ? 'bg-primary-100 dark:bg-primary-900/40 border-primary-300 dark:border-primary-600 text-primary-700 dark:text-primary-300'
                            : 'bg-gray-100 dark:bg-gray-700 border-gray-200 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
                        }`}
                      >
                        <span>{g.emoji}</span>
                        <span className="font-medium">{g.count}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="relative flex-shrink-0">
                <button
                  onClick={() => setReactingId(id => id === c.id ? null : c.id)}
                  title="Reaccionar"
                  className="opacity-0 group-hover:opacity-100 p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition-all rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
                >
                  <Icon as={SmilePlus} size={15} />
                </button>
                {reactingId === c.id && (
                  <MessageReactionPicker
                    onSelect={emoji => handleToggleReaction(c, emoji)}
                    onClose={() => setReactingId(null)}
                  />
                )}
              </div>
            </div>
          ))}
          <div ref={bottomRef} />
        </div>
        </div>

        {/* Footer */}
        <div className="px-5 pb-5 pt-3 border-t border-gray-100 dark:border-gray-700 flex-shrink-0">
          <div className="relative">
            <textarea
              ref={textareaRef}
              rows={2}
              value={text}
              onChange={handleTextChange}
              onKeyDown={handleKeyDown}
              placeholder="Agregar un comentario... Usá @ para mencionar"
              className="w-full text-sm px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-gray-800 dark:text-gray-200 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-primary-400 resize-none"
            />
            {/* Mention autocomplete dropdown */}
            {mentionQuery !== null && mentionMatches.length > 0 && (
              <div className="absolute bottom-full mb-1 left-0 right-0 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 rounded-xl shadow-lg overflow-hidden z-10">
                {mentionMatches.map((m, i) => (
                  <button
                    key={m.id}
                    type="button"
                    onMouseDown={e => { e.preventDefault(); selectMention(m) }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm text-left transition-colors ${i === mentionIdx ? 'bg-primary-50 dark:bg-primary-900/30' : 'hover:bg-gray-50 dark:hover:bg-gray-700'}`}
                  >
                    <img
                      src={avatarUrl(m.avatar)}
                      alt={m.name}
                      className="w-6 h-6 rounded-full object-cover border border-gray-200 dark:border-gray-600 flex-shrink-0"
                    />
                    <span className="text-gray-800 dark:text-gray-200 font-medium">{m.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          {error && (
            <p className="text-xs text-red-500 mt-1">{error}</p>
          )}
          <div className="flex justify-end mt-2">
            <button
              onClick={handleSubmit}
              disabled={saving || !text.trim()}
              className="text-sm px-4 py-1.5 bg-primary-600 hover:bg-primary-700 disabled:opacity-50 text-white rounded-lg font-medium transition-colors"
            >
              {saving ? 'Enviando...' : 'Enviar'}
            </button>
          </div>
        </div>

      </div>

      {/* Lightbox de imagen adjunta */}
      {lightbox && (
        <div
          className="fixed inset-0 z-[60] bg-black/80 flex items-center justify-center p-4"
          onClick={() => setLightbox(null)}
        >
          <img src={lightbox} alt="" className="max-w-full max-h-full rounded-lg" />
          <button
            onClick={() => setLightbox(null)}
            className="absolute top-4 right-4 text-white text-3xl leading-none"
          >
            ×
          </button>
        </div>
      )}
    </div>
  )
}
