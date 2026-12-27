import {
  AlarmClock, AtSign, Bell, Bot, Briefcase, CalendarDays, CalendarX, Check, Download, Hand, Lock, LockOpen,
  Mail, MessageSquare, Palmtree, Pencil, Play, Plus, Smartphone, Trash2, TriangleAlert, Trophy, UserRound,
} from 'lucide-react'

// Cómo se ve una notificación y a dónde lleva. Qué pide de la persona (pestaña, urgencia)
// NO se decide acá: viene del backend en `bucket` y `urgent` (lib/notificationCatalog.js).

const ICONS = {
  BLOCKED: Lock, UNBLOCKED: LockOpen, STARTED: Play, COMPLETED: Check, TASK_DELETED: Trash2,
  TASK_MENTION: AtSign, TASK_COMMENT: MessageSquare, TASK_DUE: AlarmClock, TASK_DUE_CHANGED: AlarmClock,
  ADDED_TO_PROJECT: Plus, LEAD_ASSIGNED: Briefcase, LEAD_CREATED: Briefcase, CHAT_MENTION: MessageSquare,
  CONTENT_MENTION: AtSign, CONTENT_APPROVED: Check, CONTENT_CHANGES_REQUESTED: Pencil,
  CONTENT_CLIENT_COMMENT: MessageSquare, CONTENT_RETENTION: TriangleAlert, PORTAL_CLIENT_LOGIN: UserRound,
  WHATSAPP_MESSAGE: Smartphone, WHATSAPP_CONNECTION: Smartphone, WHATSAPP_APP_INACTIVE: Smartphone,
  WHATSAPP_BOT_CAP: Bot, WHATSAPP_BOT_CHANGED: Bot, VACATION_REQUEST: Hand, VACATION_REVIEWED: Palmtree,
  BENEFIT_REQUEST: Hand, BENEFIT_REVIEWED: Hand, LEGAJO_UPDATED: UserRound, LEGAJO_REQUESTED: UserRound,
  CALENDAR_INVITE: CalendarDays, CALENDAR_RESPONSE: CalendarDays, CALENDAR_CONNECTION: CalendarX,
  YOUTUBE_DATA: TriangleAlert, MAILING_LAUNCHED: Mail, GAME_LAUNCHED: Trophy, FINANCE_EXPORT: Download,
}

export function notificationIcon(n) {
  // Sin actor, un bloqueo o un comentario lo hizo un agente.
  if (!n.actor && (n.type === 'BLOCKED' || n.type === 'TASK_COMMENT')) return Bot
  return ICONS[n.type] || Bell
}

const WHATSAPP_NUMBER = ['WHATSAPP_CONNECTION', 'WHATSAPP_APP_INACTIVE', 'WHATSAPP_BOT_CAP', 'WHATSAPP_BOT_CHANGED']

/** Ruta de la notificación, o null si no navega (chat y juegos abren con un evento). */
export function notificationDest(n, { isAdmin = false } = {}) {
  const ventas = isAdmin ? '/admin/ventas' : '/ventas'
  const isMessage = n.type === 'WHATSAPP_MESSAGE'
  const isNumber = WHATSAPP_NUMBER.includes(n.type)

  // WhatsApp de un proyecto (trae projectId): su sección, no Ventas.
  if (n.projectId && (isMessage || isNumber)) {
    const base = `/whatsapp?projectId=${n.projectId}`
    if (isMessage && n.whatsappConversationId) return `${base}&conversation=${n.whatsappConversationId}`
    return `${base}&tab=${n.type.startsWith('WHATSAPP_BOT') ? 'bot' : 'config'}`
  }
  if (n.leadId) return `${ventas}?lead=${n.leadId}`
  // Chat sin lead (lo típico de lo que atiende el bot): esa conversación en la bandeja.
  if (isMessage && n.whatsappConversationId) return `${ventas}?tab=whatsapp&conversation=${n.whatsappConversationId}`
  if (isNumber) return `${ventas}?tab=whatsapp`

  switch (n.type) {
    case 'CHAT_MENTION':
    case 'GAME_LAUNCHED':       return null
    case 'CALENDAR_CONNECTION': return '/calendario' // ahí está "Reconectar"
    case 'CONTENT_RETENTION':   return '/preferences?tab=global#limpieza-contenido'
    // La tabla de facturas: con el zip listo aparece arriba "Descargar".
    case 'FINANCE_EXPORT':      return '/finanzas?tab=facturas'
    case 'VACATION_REQUEST':
    case 'BENEFIT_REQUEST':     return '/admin/rrhh'
    // Las revisiones van al perfil: quien pidió puede no tener acceso a RRHH.
    case 'VACATION_REVIEWED':
    case 'BENEFIT_REVIEWED':    return '/profile'
    case 'LEGAJO_REQUESTED':    return '/profile?legajo=missing'
    case 'LEGAJO_UPDATED':      return `/admin/rrhh?tab=personas${n.actor?.id ? `&userId=${n.actor.id}` : ''}`
    case 'YOUTUBE_DATA':
      if (n.projectId) return `/marketing?tab=rrss&sub=youtube&projectId=${n.projectId}`
      break
    case 'MAILING_LAUNCHED':
      if (n.projectId) return `/marketing?tab=mailing&sub=campanas&projectId=${n.projectId}`
      break
    case 'TASK_DUE':
      if (!n.taskId) return '/' // varias tareas: el Dashboard, con el semáforo
      break
    default:
  }
  if (n.calendarEvent) return `/calendario?view=semana&date=${n.calendarEvent.date}`
  if (n.contentPieceId) {
    const thread = n.type === 'CONTENT_CLIENT_COMMENT' || n.type === 'CONTENT_MENTION'
    return `/contenido?projectId=${n.projectId}&piece=${n.contentPieceId}${thread ? '&pieceTab=comentarios' : ''}`
  }
  if (n.projectId) return `/proyectos/${n.projectId}${n.taskId ? `?task=${n.taskId}` : ''}`
  return null
}

/** ¿El destino es una tarea? Esas se abren en el lugar, sin salir de la pantalla. */
export function opensTask(n) {
  return !!n.taskId && !n.leadId && !n.calendarEvent && !n.contentPieceId && n.type !== 'TASK_DELETED'
}

const dayStart = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

function dayLabel(createdAt, now) {
  const days = Math.round((dayStart(now) - dayStart(new Date(createdAt))) / 86400000)
  if (days <= 0) return 'Hoy'
  if (days === 1) return 'Ayer'
  return days < 7 ? 'Esta semana' : 'Antes'
}

function groupBy(items, labelOf) {
  const groups = new Map()
  for (const n of items) {
    const title = labelOf(n)
    if (!groups.has(title)) groups.set(title, [])
    groups.get(title).push(n)
  }
  return [...groups].map(([title, list]) => ({ title, items: list }))
}

/** "Para vos": sin leer, lo urgente primero y el resto por día. Las leídas van aparte. */
export function actionSections(items, now = new Date()) {
  const unread = items.filter(n => !n.read)
  const urgent = unread.filter(n => n.urgent)
  return {
    sections: [
      ...(urgent.length ? [{ title: 'Urgente', urgent: true, items: urgent }] : []),
      ...groupBy(unread.filter(n => !n.urgent), n => dayLabel(n.createdAt, now)),
    ],
    seen: items.filter(n => n.read),
  }
}

/** "Para enterarte": por proyecto, el de la novedad más reciente primero. */
export function infoSections(items) {
  return groupBy(items, n => n.project?.name || 'Equipo')
}

export function shortTime(createdAt, now = new Date()) {
  const date = new Date(createdAt)
  const mins = Math.floor((now - date) / 60000)
  if (mins < 1) return 'ahora'
  if (mins < 60) return `${mins} min`
  const label = dayLabel(createdAt, now)
  if (label === 'Hoy') return `${Math.floor(mins / 60)} h`
  if (label === 'Ayer') return date.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false })
  return date.toLocaleDateString('es-AR', { day: 'numeric', month: 'short' })
}
