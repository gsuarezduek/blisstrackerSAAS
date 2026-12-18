import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import useMyAgents, { agentName } from '../hooks/useMyAgents'
import api from '../api/client'
import { useAuth } from '../context/AuthContext'
import useRoles from '../hooks/useRoles'
import { avatarUrl } from '../utils/avatarUrl'
import HowToButton from './HowToButton'
import { useTaskFileUpload, MAX_FILE_BYTES, fmtMb } from './taskFileUpload'
import { fmtBytes, iconFor } from '../lib/fileIcons'
import { TriangleAlert, Lightbulb, Paperclip, Repeat, CalendarDays, ListChecks, AlarmClock } from 'lucide-react'
import { Icon } from './ui/Icon'
import { matchesSearch } from '../utils/textSearch'
import { useChecklistTemplates } from './dashboard/ChecklistTemplates'
import DueDatePicker from './dashboard/DueDatePicker'

const MONTH_NAMES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']

// Horarios cada 15 minutos (00:00–23:45) para el bloqueo de Calendario — evita minutos sueltos tipo "9:38".
const SCHEDULED_TIME_OPTIONS = Array.from({ length: 24 * 4 }, (_, i) => {
  const h = String(Math.floor(i / 4)).padStart(2, '0')
  const m = String((i % 4) * 15).padStart(2, '0')
  return `${h}:${m}`
})

function ProjectCombobox({ projects, value, onChange, userId }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const containerRef = useRef(null)
  const inputRef = useRef(null)

  const selected = projects.find(p => String(p.id) === value)

  const filtered = query.trim() === ''
    ? projects
    : projects.filter(p => matchesSearch(p.name, query))

  // Agrupar en Favoritos → Mis proyectos (soy del equipo) → Otros, respetando el filtro.
  const groups = useMemo(() => {
    const fav = [], mine = [], others = []
    for (const p of filtered) {
      if (p.starred) fav.push(p)
      else if (p.members?.some(pm => pm.user?.id === userId)) mine.push(p)
      else others.push(p)
    }
    return [
      { label: 'Favoritos', items: fav },
      { label: 'Mis proyectos',     items: mine },
      { label: 'Otros proyectos',   items: others },
    ].filter(g => g.items.length > 0)
  }, [filtered, userId])

  // Cerrar al hacer click fuera
  useEffect(() => {
    function handleClick(e) {
      if (!containerRef.current?.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [])

  function handleSelect(project) {
    onChange(String(project.id))
    setQuery('')
    setOpen(false)
  }

  function handleInputChange(e) {
    setQuery(e.target.value)
    setOpen(true)
    onChange('') // limpiar selección mientras busca
  }

  function handleFocus() {
    setQuery('')
    setOpen(true)
  }

  return (
    <div ref={containerRef} className="relative">
      <div
        className={`flex items-center w-full border rounded-lg px-3 py-2 text-sm bg-white dark:bg-gray-700 dark:border-gray-600 focus-within:ring-2 focus-within:ring-primary-500 focus-within:border-transparent transition-shadow ${open ? 'ring-2 ring-primary-500 border-transparent' : 'border-gray-300 dark:border-gray-600'}`}
      >
        <input
          ref={inputRef}
          type="text"
          value={open ? query : (selected?.name ?? '')}
          onChange={handleInputChange}
          onFocus={handleFocus}
          placeholder="Buscar proyecto..."
          className="flex-1 bg-transparent outline-none text-gray-900 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 min-w-0"
        />
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 20 20"
          fill="currentColor"
          className={`w-4 h-4 text-gray-400 flex-shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
        >
          <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clipRule="evenodd" />
        </svg>
      </div>

      {open && (
        <ul className="absolute z-10 mt-1 w-full bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg shadow-lg max-h-52 overflow-y-auto">
          {groups.length === 0 && (
            <li className="px-3 py-2 text-sm text-gray-400 dark:text-gray-500">Sin resultados</li>
          )}
          {groups.map(g => (
            <li key={g.label}>
              <p className="px-3 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-gray-400 dark:text-gray-500">
                {g.label}
              </p>
              <ul>
                {g.items.map(p => (
                  <li
                    key={p.id}
                    onMouseDown={() => handleSelect(p)}
                    className={`px-3 py-2 text-sm cursor-pointer transition-colors ${
                      String(p.id) === value
                        ? 'bg-primary-50 dark:bg-primary-900/30 text-primary-700 dark:text-primary-400 font-medium'
                        : 'text-gray-800 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-600'
                    }`}
                  >
                    {p.name}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// Validación liviana: solo detecta lo claramente insuficiente
function getGtdWarning(desc) {
  const trimmed = desc.trim()
  if (trimmed.length === 0) return null
  if (trimmed.length < 10) return 'La descripción es muy corta. ¿Qué resultado específico buscás?'
  if (trimmed.length > 140) return 'Esta tarea parece demasiado amplia. Considerá dividirla en pasos más concretos.'
  return null
}

export default function AddTaskModal({ onAdd, onClose, lockedProject, defaultProject, alertaGTD, defaultDescription, defaultDueDate }) {
  const { user } = useAuth()
  const { labelFor } = useRoles()
  const [description, setDescription] = useState(defaultDescription || '')
  const [projectId, setProjectId] = useState(() => {
    const initial = lockedProject || defaultProject
    return initial ? String(initial.id) : ''
  })
  // Precargamos el proyecto por defecto para que el combobox lo muestre sin
  // esperar al fetch de /projects (evita el parpadeo de "sin selección").
  const [projects, setProjects] = useState(defaultProject ? [defaultProject] : [])
  const [members, setMembers] = useState([])
  const [assigneeId, setAssigneeId] = useState('') // userId, o 'agent:any' / 'agent:<id>' = la hace mi agente
  const myAgents = useMyAgents()
  const [loading, setLoading] = useState(false)
  const [showGtdWarning, setShowGtdWarning] = useState(false)

  // @mención en la descripción: notifica a quien se mencione, sea o no la responsable
  // de la tarea (ej. "Para mí, avisale a @Fulano").
  const descRef = useRef(null)
  const [mentionQuery, setMentionQuery] = useState(null) // null = inactivo
  const [mentionStart, setMentionStart] = useState(-1)
  const [mentionIdx, setMentionIdx] = useState(0)
  const mentionMatches = mentionQuery !== null
    ? members.filter(m => matchesSearch(m.name, mentionQuery))
    : []

  // Opciones de tarea recurrente / futura (mutuamente excluyentes con la tarea normal)
  const [taskMode, setTaskMode] = useState('normal') // 'normal' | 'recurring' | 'future'
  // Subtareas opcionales, una por línea. Se escriben acá porque el checklist se piensa
  // junto con la tarea, no después de crearla. En una tarea recurrente quedan como
  // plantilla de la serie y cada ocurrencia nace con ellas sin tildar.
  const [showChecklist, setShowChecklist] = useState(false)
  // Fecha límite real (Task.dueDate): para cuándo TIENE que estar. Plegada por default:
  // la mayoría de las tareas no tiene una, y GTD insiste en no inventarlas.
  const [dueDate, setDueDate] = useState(defaultDueDate || '')
  const [showDue, setShowDue] = useState(!!defaultDueDate)
  const [checklistText, setChecklistText] = useState('')
  const [frequency, setFrequency] = useState('weekly') // daily | weekly | monthly | annual
  const [weekdays, setWeekdays] = useState([]) // 0=domingo … 6=sábado (solo weekly)
  const [recurDate, setRecurDate] = useState(() => new Date().toLocaleDateString('en-CA')) // calendario: monthly usa el día, annual usa día+mes
  const [endMode, setEndMode] = useState('never') // never | custom
  const [endDate, setEndDate] = useState('')
  const [scheduledDate, setScheduledDate] = useState('')
  // Bloqueo horario opcional en el Calendario (ver Task.scheduledTime) — aplica a
  // cualquier modo (normal/recurring/future), independiente entre sí.
  const [scheduledTime, setScheduledTime] = useState('')
  const [scheduledDurationMins, setScheduledDurationMins] = useState(30)
  const [optErr, setOptErr] = useState('')
  const [submitError, setSubmitError] = useState('')

  // Adjuntos elegidos ANTES de crear la tarea: se guardan como File[] en memoria
  // (no se puede presignar sin un taskId real — la carpeta destino en R2 depende
  // de task.description/task.project) y se suben recién cuando POST /tasks
  // devuelve el id, reusando el mismo hook que TaskCommentsModal.jsx.
  const [pendingFiles, setPendingFiles] = useState([])
  const [pendingFileError, setPendingFileError] = useState('')
  const pendingFileInputRef = useRef(null)
  const [createdTaskId, setCreatedTaskId] = useState(null)
  const [resolvedCount, setResolvedCount] = useState(0) // adjuntos ya subidos con éxito
  const uploadStartedRef = useRef(false)

  const { queue: uploadQueue, handleFiles: uploadFilesToTask } = useTaskFileUpload({
    taskId: createdTaskId,
    onUploaded: () => setResolvedCount(c => c + 1),
  })

  // Recién con el taskId real (post-creación) el hook queda apuntando al endpoint
  // correcto — este efecto dispara la subida real de lo que se eligió antes.
  useEffect(() => {
    if (createdTaskId && !uploadStartedRef.current) {
      uploadStartedRef.current = true
      uploadFilesToTask(pendingFiles)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createdTaskId])

  // La tarea ya se agregó (onAdd se llamó apenas se creó); este modal se queda
  // abierto solo para mostrar el progreso de los adjuntos y se cierra solo
  // (automáticamente) cuando TODOS se subieron con éxito. Comparar contra
  // pendingFiles.length (no "la cola quedó vacía") evita cerrar de arranque, en
  // el instante en que recién se disparó la subida y la cola todavía no se
  // pobló. Si algo falla, resolvedCount nunca llega al total — queda visible
  // con su error y el usuario cierra manualmente con la × sabiendo qué faltó.
  useEffect(() => {
    if (createdTaskId && resolvedCount >= pendingFiles.length) {
      onClose()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createdTaskId, resolvedCount])

  function handlePickPendingFiles(e) {
    const files = Array.from(e.target.files || [])
    e.target.value = ''
    if (!files.length) return
    const tooBig = files.filter(f => f.size > MAX_FILE_BYTES)
    const ok = files.filter(f => f.size <= MAX_FILE_BYTES)
    setPendingFileError(tooBig.length ? `${tooBig.map(f => f.name).join(', ')} supera el máximo permitido (${fmtMb(MAX_FILE_BYTES)}).` : '')
    if (ok.length) setPendingFiles(prev => [...prev, ...ok])
  }

  function removePendingFile(idx) {
    setPendingFiles(prev => prev.filter((_, i) => i !== idx))
  }

  // Ocupado: mientras se guarda la tarea, o después de creada mientras se suben
  // los adjuntos elegidos (el modal sigue abierto solo para eso).
  const attaching = createdTaskId !== null

  const todayStr = new Date().toLocaleDateString('en-CA')
  const toggleWeekday = (d) => setWeekdays(prev => prev.includes(d) ? prev.filter(x => x !== d) : [...prev, d].sort((a, b) => a - b))

  const gtdWarning = useMemo(() => getGtdWarning(description), [description])

  const selectMention = useCallback((member) => {
    const cursorPos = descRef.current?.selectionStart ?? description.length
    const before = description.slice(0, mentionStart)
    const after  = description.slice(cursorPos)
    const newText = `${before}@${member.name} ${after}`
    setDescription(newText)
    setMentionQuery(null)
    setMentionStart(-1)
    const newCursor = mentionStart + member.name.length + 2
    setTimeout(() => {
      descRef.current?.focus()
      descRef.current?.setSelectionRange(newCursor, newCursor)
    }, 0)
  }, [description, mentionStart])

  function handleDescChange(e) {
    const val = e.target.value
    const pos = e.target.selectionStart
    setDescription(val)
    setShowGtdWarning(false)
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

  function handleDescKeyDown(e) {
    if (mentionQuery !== null && mentionMatches.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setMentionIdx(i => Math.min(i + 1, mentionMatches.length - 1)); return }
      if (e.key === 'ArrowUp')   { e.preventDefault(); setMentionIdx(i => Math.max(i - 1, 0)); return }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); selectMention(mentionMatches[mentionIdx]); return }
      if (e.key === 'Escape') { setMentionQuery(null); return }
    }
  }

  useEffect(() => {
    if (lockedProject) return
    // Sin lockedProject el selector queda editable: si hay defaultProject arranca
    // preseleccionado (ver estado inicial de projectId/projects), si no arranca vacío
    // y el usuario elige (favoritos → los suyos → el resto, o filtrando por texto).
    // Los proyectos privados que no son el mío (locked, ver "Proyectos privados")
    // quedan afuera: no tiene sentido ofrecer crear una tarea en un proyecto cuyo
    // contenido no se puede ver (y el backend la rechazaría igual).
    api.get('/projects').then(r => setProjects(r.data.filter(p => !p.locked)))
  }, [lockedProject])

  // Todos los integrantes activos del workspace: cualquiera puede ser asignado,
  // sea o no del equipo del proyecto.
  useEffect(() => {
    api.get('/workspaces/current/members')
      .then(r => setMembers(r.data.filter(m => m.active)))
      .catch(() => {})
  }, [])

  // Reset assignee to self when project changes
  useEffect(() => {
    setAssigneeId(user ? String(user.id) : '')
  }, [projectId, user])

  // Separar el equipo del proyecto (los que trabajan principalmente acá) del
  // resto del workspace, sin impedir asignar a estos últimos.
  const projectMemberIds = new Set((lockedProject
    ? (lockedProject.members ?? [])
    : (projects.find(p => String(p.id) === projectId)?.members ?? [])
  ).map(pm => pm.user.id))

  const teamOptions  = members.filter(m => projectMemberIds.has(m.id))
  const otherOptions = members.filter(m => !projectMemberIds.has(m.id))

  async function doSubmit(startNow = false) {
    setLoading(true)
    setSubmitError('')
    try {
      const body = { description: description.trim(), projectId }
      if (assigneeId.startsWith('agent:')) {
        // La ejecuta uno de mis agentes (Task.isAgentTask): queda a mi nombre, en la
        // pestaña "Agentes" del Dashboard. 'agent:any' = cualquiera de mis agentes.
        body.executor = 'agent'
        const agentId = assigneeId.slice('agent:'.length)
        if (agentId !== 'any') body.agentId = Number(agentId)
      } else if (assigneeId && assigneeId !== String(user?.id)) body.targetUserId = assigneeId
      if (scheduledTime) {
        body.scheduledTime = scheduledTime
        body.scheduledDurationMins = scheduledDurationMins
      }
      // El backend parte por líneas y limpia viñetas (lib/taskChecklist.js), así que
      // se manda el texto crudo.
      if (checklistText.trim()) body.checklist = checklistText
      if (dueDate && taskMode !== 'recurring') body.dueDate = dueDate
      if (taskMode === 'future') {
        body.scheduledFor = scheduledDate
      } else if (taskMode === 'recurring') {
        body.recurrence = {
          frequency,
          ...(frequency === 'weekly' ? { weekdays } : {}),
          ...(frequency === 'monthly' ? { dayOfMonth: Number(recurDate.slice(8, 10)) } : {}),
          ...(frequency === 'annual' ? { dayOfMonth: Number(recurDate.slice(8, 10)), month: Number(recurDate.slice(5, 7)) } : {}),
          ...(endMode === 'custom' && endDate ? { endDate } : {}),
        }
      }
      let { data } = await api.post('/tasks', body)
      if (startNow) {
        // La tarea ya quedó creada; si no se pudo iniciar (p. ej. ya hay una en
        // curso), la agregamos igual como pendiente.
        try {
          const res = await api.patch(`/tasks/${data.id}/start`)
          data = res.data
        } catch { /* se agrega sin iniciar */ }
      }
      // La tarea ya existe: la reflejamos ya mismo en la lista del usuario aunque
      // los adjuntos (si eligió alguno) sigan subiendo en segundo plano.
      onAdd(data)
      if (pendingFiles.length > 0) {
        setCreatedTaskId(data.id) // dispara el efecto que sube los adjuntos y cierra al terminar
        return
      }
      onClose()
    } catch (err) {
      setSubmitError(err.response?.data?.error || 'No se pudo crear la tarea')
    } finally {
      setLoading(false)
    }
  }

  function validateOptions() {
    if (taskMode === 'future') {
      if (!scheduledDate) return 'Elegí la fecha en que debe aparecer la tarea.'
      if (scheduledDate <= todayStr) return 'La fecha debe ser posterior a hoy.'
      if (dueDate && dueDate < scheduledDate) return 'La fecha límite no puede ser anterior al día en que aparece la tarea.'
    }
    if (dueDate && taskMode !== 'recurring' && dueDate < todayStr) return 'La fecha límite no puede ser anterior a hoy.'
    if (taskMode === 'recurring') {
      if (frequency === 'weekly' && weekdays.length === 0) return 'Elegí al menos un día de la semana.'
      if ((frequency === 'monthly' || frequency === 'annual') && !recurDate) return 'Elegí desde el calendario el día en que se repite.'
      if (endMode === 'custom' && !endDate) return 'Elegí la fecha de finalización o seleccioná "Nunca".'
      if (endMode === 'custom' && endDate && endDate < todayStr) return 'La fecha de finalización no puede ser anterior a hoy.'
    }
    return ''
  }

  async function attemptSubmit(startNow) {
    if (!description.trim() || !projectId) return
    const err = validateOptions()
    if (err) { setOptErr(err); return }
    setOptErr('')
    if (gtdWarning && !showGtdWarning) {
      setShowGtdWarning(true)
      return
    }
    await doSubmit(startNow)
  }

  function handleSubmit(e) {
    e.preventDefault()
    attemptSubmit(false)
  }

  // "Iniciar ahora" solo aplica a tareas normales asignadas a uno mismo:
  // no se puede iniciar una tarea futura/recurrente ni la de otra persona.
  const canStartNow = taskMode === 'normal' && (!assigneeId || assigneeId === String(user?.id))

  const submitLabel = attaching
    ? (uploadQueue.some(it => it.status === 'error') ? 'Revisá los adjuntos con error' : 'Subiendo adjuntos...')
    : loading ? 'Guardando...'
    : showGtdWarning ? 'Guardar igual'
    : taskMode === 'recurring' ? 'Crear tarea recurrente'
    : taskMode === 'future' ? 'Programar tarea'
    : 'Agregar tarea'

  const startLabel = loading ? 'Guardando...' : showGtdWarning ? 'Iniciar igual' : 'Iniciar ahora'

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="relative bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-md p-6 max-h-[90vh] overflow-y-auto">
        <button
          type="button"
          onClick={onClose}
          aria-label="Cerrar"
          className="absolute top-4 right-4 p-1 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
        >
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-5 h-5">
            <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
          </svg>
        </button>
        <h2 className="text-lg font-bold text-gray-900 dark:text-white mb-4 pr-8">Nueva tarea</h2>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Descripción</label>
            <div className="relative">
              <textarea
                ref={descRef}
                autoFocus
                required
                rows={3}
                value={description}
                onChange={handleDescChange}
                onKeyDown={handleDescKeyDown}
                className={`w-full border dark:bg-gray-700 dark:text-gray-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 resize-none transition-colors ${
                  showGtdWarning
                    ? 'border-amber-400 focus:ring-amber-400'
                    : 'border-gray-300 dark:border-gray-600 focus:ring-primary-500'
                }`}
                placeholder="¿Qué vas a hacer? Usá @ para mencionar a alguien"
              />
              {mentionQuery !== null && mentionMatches.length > 0 && (
                <div className="absolute z-10 mt-1 left-0 right-0 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 rounded-xl shadow-lg overflow-hidden">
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
            {showGtdWarning && gtdWarning && (
              <div className="mt-2 flex gap-2 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-300 dark:border-amber-700 p-3">
                <Icon as={TriangleAlert} size={15} className="text-amber-500 mt-0.5" />
                <div className="text-xs text-amber-800 dark:text-amber-300">
                  <p className="font-medium mb-1">Sugerencia GTD</p>
                  <p>{gtdWarning}</p>
                </div>
              </div>
            )}
            {alertaGTD && (
              <div className="mt-2 flex gap-2 rounded-lg bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 p-3">
                <Icon as={Lightbulb} size={15} className="text-blue-500 mt-0.5" />
                <div className="text-xs text-blue-800 dark:text-blue-300">
                  <p className="font-medium mb-1">Tu coach de hoy detectó tareas vagas</p>
                  <p className="whitespace-pre-wrap">{alertaGTD}</p>
                </div>
              </div>
            )}
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Proyecto / Cliente</label>
            {lockedProject ? (
              <div className="w-full border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700/50 rounded-lg px-3 py-2 text-sm text-gray-600 dark:text-gray-300">
                {lockedProject.name}
              </div>
            ) : (
              <ProjectCombobox projects={projects} value={projectId} onChange={setProjectId} userId={user?.id} />
            )}
          </div>

          {(members.length > 1 || myAgents.length > 0) && (
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Asignar a</label>
              <select
                value={assigneeId}
                onChange={e => setAssigneeId(e.target.value)}
                className="w-full border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
              >
                {teamOptions.length > 0 && (
                  <optgroup label="Equipo del proyecto">
                    {teamOptions.map(u => (
                      <option key={u.id} value={String(u.id)}>
                        {u.name}{String(u.id) === String(user?.id) ? ' (yo)' : ''}{u.role ? ` — ${labelFor(u.role)}` : ''}
                      </option>
                    ))}
                  </optgroup>
                )}
                {otherOptions.length > 0 && (
                  <optgroup label="Otros del workspace">
                    {otherOptions.map(u => (
                      <option key={u.id} value={String(u.id)}>
                        {u.name}{String(u.id) === String(user?.id) ? ' (yo)' : ''}{u.role ? ` — ${labelFor(u.role)}` : ''}
                      </option>
                    ))}
                  </optgroup>
                )}
                {myAgents.length > 0 && (
                  <optgroup label="La hace mi agente de IA">
                    {myAgents.length > 1 && <option value="agent:any">Cualquiera de mis agentes</option>}
                    {myAgents.map(a => (
                      <option key={a.id} value={`agent:${a.id}`}>{agentName(a)}</option>
                    ))}
                  </optgroup>
                )}
              </select>
              {assigneeId.startsWith('agent:') && (
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                  La ejecuta tu agente: no ocupa tu tarea en curso y la ves en la pestaña Agentes. El agente la toma la próxima vez que revise su lista.
                </p>
              )}
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Adjuntos</label>
              {!attaching && (
                <button
                  type="button"
                  onClick={() => pendingFileInputRef.current?.click()}
                  className="text-xs font-medium text-primary-600 dark:text-primary-400 hover:text-primary-700 dark:hover:text-primary-300 inline-flex items-center gap-1"
                >
                  <Icon as={Paperclip} size={13} />Adjuntar archivo
                </button>
              )}
              <input ref={pendingFileInputRef} type="file" multiple className="hidden" onChange={handlePickPendingFiles} />
            </div>
            {pendingFileError && <p className="text-xs text-red-500 mb-1">{pendingFileError}</p>}
            {!attaching && pendingFiles.length > 0 && (
              <div className="space-y-1">
                {pendingFiles.map((f, i) => (
                  <div key={`${f.name}-${i}`} className="group flex items-center gap-2 text-sm px-2 py-1 rounded-lg bg-gray-50 dark:bg-gray-700/40">
                    <Icon as={iconFor(f.type)} size={15} className="text-gray-400" />
                    <span className="flex-1 min-w-0 truncate text-gray-700 dark:text-gray-300">{f.name}</span>
                    <span className="flex-shrink-0 text-xs text-gray-400 dark:text-gray-500">{fmtBytes(f.size)}</span>
                    <button
                      type="button"
                      onClick={() => removePendingFile(i)}
                      className="flex-shrink-0 text-gray-400 hover:text-red-500"
                    >
                      ×
                    </button>
                  </div>
                ))}
                <p className="text-[11px] text-gray-400 dark:text-gray-500">Se suben apenas creás la tarea.</p>
              </div>
            )}
            {attaching && (
              <div className="space-y-1">
                {uploadQueue.map(item => (
                  <div key={item.id} className="flex items-center gap-2 text-sm px-2 py-1 rounded-lg bg-gray-50 dark:bg-gray-700/40">
                    <Icon as={Paperclip} size={14} className="text-gray-400" />
                    <span className="flex-1 min-w-0 truncate text-gray-600 dark:text-gray-300">{item.name}</span>
                    <span className={`flex-shrink-0 text-xs ${item.status === 'error' ? 'text-red-500' : 'text-gray-400 dark:text-gray-500'}`}>
                      {item.status === 'error' ? (item.error || 'Error') : `${item.progress}%`}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Subtareas (checklist) — ver TaskChecklist.jsx: no son Task, son texto + tilde */}
          <div>
            {showChecklist ? (
              <>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  Subtareas <span className="font-normal text-gray-400 dark:text-gray-500">(una por línea)</span>
                </label>
                <TemplatePicker projectId={projectId} onPick={t => setChecklistText(prev => {
                  // Se suma a lo que ya estaba escrito, no lo pisa: puede venir de otra
                  // plantilla o de pasos propios de esta tarea.
                  const current = prev.trim()
                  return (current ? current + '\n' : '') + t.items.join('\n')
                })} />
                <textarea
                  rows={3}
                  value={checklistText}
                  onChange={e => setChecklistText(e.target.value)}
                  placeholder={'Escribir el borrador\nRevisar con el cliente\nPublicar'}
                  className="w-full border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 resize-none"
                />
                <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-1">
                  {taskMode === 'recurring'
                    ? 'Cada ocurrencia de la serie nace con estas subtareas sin tildar.'
                    : 'Se ven como checklist en la tarea, con el progreso en el Dashboard.'}
                </p>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setShowChecklist(true)}
                className="inline-flex items-center gap-1 text-sm text-gray-500 dark:text-gray-400 hover:text-primary-600 dark:hover:text-primary-400"
              >
                <Icon as={ListChecks} size={14} />Agregar subtareas
              </button>
            )}
          </div>

          {/* Fecha límite (Task.dueDate) — distinta de "Tarea futura", que dice cuándo aparece */}
          <div>
            {taskMode === 'recurring' ? (
              showDue && <p className="text-[11px] text-gray-400 dark:text-gray-500">Una tarea recurrente todavía no lleva fecha límite.</p>
            ) : showDue ? (
              <>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Fecha límite</label>
                <DueDatePicker value={dueDate} onChange={setDueDate}
                  min={taskMode === 'future' && scheduledDate > todayStr ? scheduledDate : todayStr} />
                <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-1">
                  Solo si hay una fecha real: una entrega al cliente, una publicación, un plazo acordado. Te avisamos cuando se acerque.
                </p>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setShowDue(true)}
                className="inline-flex items-center gap-1 text-sm text-gray-500 dark:text-gray-400 hover:text-primary-600 dark:hover:text-primary-400"
              >
                <Icon as={AlarmClock} size={14} />Poner fecha límite
              </button>
            )}
          </div>

          <div className="flex gap-3 pt-2">
            {canStartNow && (
              <button
                type="button"
                onClick={() => attemptSubmit(true)}
                disabled={loading || attaching || !projectId}
                className="flex-1 inline-flex items-center justify-center gap-1.5 text-white rounded-lg py-2 text-sm font-medium transition-colors disabled:opacity-60 bg-green-600 hover:bg-green-700"
              >
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                  <path fillRule="evenodd" d="M4.5 5.653c0-1.427 1.529-2.33 2.779-1.643l11.54 6.347c1.295.712 1.295 2.573 0 3.286L7.28 19.99c-1.25.687-2.779-.217-2.779-1.643V5.653z" clipRule="evenodd" />
                </svg>
                {startLabel}
              </button>
            )}
            <button
              type="submit"
              disabled={loading || attaching || !projectId}
              className={`flex-1 text-white rounded-lg py-2 text-sm font-medium transition-colors disabled:opacity-60 ${
                showGtdWarning
                  ? 'bg-amber-500 hover:bg-amber-600'
                  : 'bg-primary-600 hover:bg-primary-700'
              }`}
            >
              {submitLabel}
            </button>
          </div>

          {/* Opciones avanzadas: tarea recurrente / futura */}
          <div className="pt-2 border-t border-gray-100 dark:border-gray-700 space-y-3">
            <div className="flex gap-2 items-center">
              <button
                type="button"
                onClick={() => { setTaskMode(m => m === 'recurring' ? 'normal' : 'recurring'); setOptErr('') }}
                className={`flex-1 rounded-lg py-1.5 text-xs font-medium border transition-colors ${
                  taskMode === 'recurring'
                    ? 'bg-primary-50 dark:bg-primary-900/30 border-primary-300 text-primary-700 dark:text-primary-400'
                    : 'border-gray-200 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700'
                }`}
              >
                <span className="inline-flex items-center justify-center gap-1.5"><Icon as={Repeat} size={13} />Tarea recurrente</span>
              </button>
              <button
                type="button"
                onClick={() => { setTaskMode(m => m === 'future' ? 'normal' : 'future'); setOptErr('') }}
                className={`flex-1 rounded-lg py-1.5 text-xs font-medium border transition-colors ${
                  taskMode === 'future'
                    ? 'bg-primary-50 dark:bg-primary-900/30 border-primary-300 text-primary-700 dark:text-primary-400'
                    : 'border-gray-200 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700'
                }`}
              >
                <span className="inline-flex items-center justify-center gap-1.5"><Icon as={CalendarDays} size={13} />Tarea futura</span>
              </button>
              <HowToButton topic="tarea.recurrente" />
            </div>

            {taskMode === 'recurring' && (
              <div className="space-y-3 rounded-lg bg-gray-50 dark:bg-gray-700/40 p-3">
                <div>
                  <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">Tipo de recurrencia</label>
                  <div className="grid grid-cols-4 gap-1.5">
                    {[['daily', 'Diaria'], ['weekly', 'Semanal'], ['monthly', 'Mensual'], ['annual', 'Anual']].map(([val, lbl]) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setFrequency(val)}
                        className={`rounded-md py-1.5 text-xs font-medium border transition-colors ${
                          frequency === val
                            ? 'bg-primary-600 border-primary-600 text-white'
                            : 'bg-white dark:bg-gray-700 border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                {frequency === 'weekly' && (
                  <div>
                    <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">Se repite el</label>
                    <div className="flex gap-1">
                      {['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'].map((lbl, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => toggleWeekday(idx)}
                          className={`flex-1 rounded-md py-1.5 text-[11px] font-medium border transition-colors ${
                            weekdays.includes(idx)
                              ? 'bg-primary-600 border-primary-600 text-white'
                              : 'bg-white dark:bg-gray-700 border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300'
                          }`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {(frequency === 'monthly' || frequency === 'annual') && (
                  <div>
                    <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">
                      {frequency === 'monthly' ? 'Día del mes en que aparece' : 'Fecha en que aparece'}
                    </label>
                    <input
                      type="date"
                      value={recurDate}
                      onChange={e => setRecurDate(e.target.value)}
                      className="w-full border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary-500"
                    />
                    {recurDate && (
                      <p className="mt-1 text-[11px] text-gray-500 dark:text-gray-400">
                        {frequency === 'monthly'
                          ? `Se repite el día ${Number(recurDate.slice(8, 10))} de cada mes.`
                          : `Se repite cada año el ${Number(recurDate.slice(8, 10))} de ${MONTH_NAMES[Number(recurDate.slice(5, 7)) - 1]}.`}
                        {frequency === 'monthly' && Number(recurDate.slice(8, 10)) > 28 && ' En meses más cortos se ajusta al último día.'}
                      </p>
                    )}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">Fecha de finalización</label>
                  <div className="flex gap-2 items-center">
                    <select
                      value={endMode}
                      onChange={e => setEndMode(e.target.value)}
                      className="border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary-500"
                    >
                      <option value="never">Nunca</option>
                      <option value="custom">Personalizada</option>
                    </select>
                    {endMode === 'custom' && (
                      <input
                        type="date"
                        min={todayStr}
                        value={endDate}
                        onChange={e => setEndDate(e.target.value)}
                        className="flex-1 border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary-500"
                      />
                    )}
                  </div>
                </div>
              </div>
            )}

            {taskMode === 'future' && (
              <div className="rounded-lg bg-gray-50 dark:bg-gray-700/40 p-3">
                <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">Aparece el día</label>
                <input
                  type="date"
                  min={todayStr}
                  value={scheduledDate}
                  onChange={e => setScheduledDate(e.target.value)}
                  className="w-full border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                />
                <p className="mt-1 text-[11px] text-gray-400 dark:text-gray-500">La tarea aparecerá en tu dashboard ese día.</p>
              </div>
            )}

            {/* Bloqueo horario opcional en el Calendario — independiente del modo
                (normal/recurrente/futura): si tiene hora, ocupa esa franja en el
                calendario de quien la tiene asignada (ver Task.scheduledTime). */}
            <div className="rounded-lg bg-gray-50 dark:bg-gray-700/40 p-3">
              <label className="flex items-center gap-2 text-xs font-medium text-gray-600 dark:text-gray-300">
                <input
                  type="checkbox"
                  checked={!!scheduledTime}
                  onChange={e => setScheduledTime(e.target.checked ? '09:00' : '')}
                  className="rounded"
                />
                Bloquear horario en el Calendario
              </label>
              {scheduledTime && (
                <div className="mt-2">
                  {taskMode === 'future' && scheduledDate && (
                    <p className="text-[11px] text-gray-500 dark:text-gray-400 mb-1">
                      Hora ese día ({Number(scheduledDate.slice(8, 10))}/{Number(scheduledDate.slice(5, 7))}):
                    </p>
                  )}
                  <div className="flex gap-2">
                    <select
                      value={scheduledTime}
                      onChange={e => setScheduledTime(e.target.value)}
                      className="flex-1 border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary-500"
                    >
                      {SCHEDULED_TIME_OPTIONS.map(t => <option key={t} value={t}>{t}</option>)}
                    </select>
                    <select
                      value={scheduledDurationMins}
                      onChange={e => setScheduledDurationMins(Number(e.target.value))}
                      className="border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary-500"
                    >
                      {[15, 30, 45, 60, 90, 120].map(d => <option key={d} value={d}>{d} min</option>)}
                    </select>
                  </div>
                </div>
              )}
              <p className="mt-1 text-[11px] text-gray-400 dark:text-gray-500">
                {taskMode === 'future' && scheduledDate
                  ? `Reserva esa franja el ${Number(scheduledDate.slice(8, 10))} de ${MONTH_NAMES[Number(scheduledDate.slice(5, 7)) - 1]} (no espera a que inicies la tarea ese día) — así nadie te agenda una reunión encima.`
                  : taskMode === 'recurring'
                    ? 'Reserva esa franja cada vez que se repita la tarea (no espera a que la inicies) — así nadie te agenda una reunión encima.'
                    : 'Reserva esa franja en tu Calendario desde ya (no espera a que inicies la tarea) — así nadie te agenda una reunión encima.'}
              </p>
            </div>

            {optErr && <p className="text-xs text-red-500">{optErr}</p>}
            {submitError && <p className="text-xs text-red-500">{submitError}</p>}
          </div>
        </form>
      </div>
    </div>
  )
}

// "Usar plantilla" del campo Subtareas: solo aparece si el proyecto elegido tiene
// plantillas (ver ChecklistTemplates.jsx). Precarga el texto; el backend las guarda
// como cualquier subtarea escrita a mano.
function TemplatePicker({ projectId, onPick }) {
  const { templates } = useChecklistTemplates(projectId, !!projectId)
  if (templates.length === 0) return null
  return (
    <select
      aria-label="Usar plantilla de subtareas"
      value=""
      onChange={e => {
        const t = templates.find(x => String(x.id) === e.target.value)
        if (t) onPick(t)
      }}
      className="mb-1.5 w-full border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
    >
      <option value="">Usar una plantilla del proyecto…</option>
      {templates.map(t => (
        <option key={t.id} value={t.id}>{t.name} ({t.items.length})</option>
      ))}
    </select>
  )
}
