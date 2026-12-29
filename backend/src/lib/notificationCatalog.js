// FUENTE ÚNICA de qué pide cada notificación. El panel tiene dos pestañas:
//   - 'action' → "Para vos": espera algo de la persona. Es lo único que suma al número.
//   - 'info'   → "Para enterarte": se lee y listo, sin número.
//
// Solo se listan los informativos: un tipo nuevo que nadie clasificó cae en "Para vos",
// así un olvido se nota (suma de más) en vez de esconder el aviso.
const INFO_TYPES = [
  'COMPLETED', 'STARTED', 'UNBLOCKED', 'ADDED_TO_PROJECT', 'GAME_LAUNCHED',
  'CONTENT_APPROVED', 'PORTAL_CLIENT_LOGIN', 'LEGAJO_UPDATED', 'MAILING_LAUNCHED',
  'WHATSAPP_BOT_CHANGED', 'PROPOSAL_CLOSED',
]

// Van arriba de todo mientras no se leyeron. BLOCKED no está acá porque depende de la
// tarea (ver isUrgent).
const URGENT_TYPES = [
  'TASK_DUE', 'WHATSAPP_CONNECTION', 'WHATSAPP_APP_INACTIVE', 'WHATSAPP_BOT_CAP',
  'CALENDAR_CONNECTION', 'YOUTUBE_DATA', 'CONTENT_RETENTION',
]

const DIGEST_TTL_MS = 24 * 3600 * 1000

function bucketOf(type) {
  return INFO_TYPES.includes(type) ? 'info' : 'action'
}

/**
 * ¿Va en "Urgente"? Un bloqueo solo si la tarea SIGUE bloqueada y a la persona le toca:
 * la delegó, la sigue, o es de su agente. El del resto del equipo del proyecto queda en
 * "Para vos" sin urgencia.
 * @param {{ type: string }} n
 * @param {{ status: string, isAgentTask: boolean, userId: number, createdById: number|null, followers: any[] }|null} task
 */
function isUrgent(n, task, userId) {
  if (n.type !== 'BLOCKED') return URGENT_TYPES.includes(n.type)
  if (!task || task.status !== 'BLOCKED') return false
  return (task.isAgentTask && task.userId === userId) || task.createdById === userId || task.followers.length > 0
}

/**
 * Avisos cuyo motivo ya se resolvió: la tarea se destrabó o se completó, otra persona
 * decidió la solicitud, la invitación se respondió, el evento se borró o ya pasó.
 *
 * Se deduce del estado actual en vez de depender de que cada camino los marque leídos
 * (completar, reasignar, editar una solicitud, MCP…). Las conexiones no están: esas las
 * marca leídas el servicio que detecta que volvieron.
 *
 * `workspaceId` se omite al mirar varios workspaces a la vez.
 */
function closedWhere({ userId, today, workspaceId }) {
  const openAndDue = {
    status: { not: 'COMPLETED' }, dueDate: { not: null, lte: today },
    ...(workspaceId ? { workDay: { workspaceId } } : {}),
  }
  return {
    OR: [
      { type: 'BLOCKED', task: { status: { not: 'BLOCKED' } } },
      { type: 'VACATION_REQUEST', vacationRequest: { status: { not: 'pending' } } },
      { type: 'BENEFIT_REQUEST', benefitRequest: { status: { not: 'pending' } } },
      {
        type: 'CALENDAR_INVITE',
        NOT: { calendarEvent: { date: { gte: today }, realMeetingId: null, participants: { some: { userId, status: 'pending' } } } },
      },
      // El cliente respondió, le dieron más tiempo o el lead cambió de estado.
      { type: 'PROPOSAL_CLOSING', lead: { proposalCloseWarnedAt: null } },
      { type: 'TASK_DUE', task: { OR: [{ status: 'COMPLETED' }, { dueDate: null }, { dueDate: { gt: today } }] } },
      // El resumen de varias tareas: cuando no queda ninguna vencida ni para hoy.
      { type: 'TASK_DUE', taskId: null, user: { tasks: { none: openAndDue } } },
    ],
  }
}

/**
 * `where` de "Para vos" pendiente. Lo comparten el panel y el punto de los otros
 * workspaces, para que digan lo mismo.
 *
 * El resumen diario de vencimientos (TASK_DUE sin actor) dice "hoy": pasado un día es
 * mentira y además llega uno nuevo, así que deja de contar.
 */
function pendingActionWhere({ now = new Date(), ...ctx }) {
  return {
    read: false,
    type: { notIn: INFO_TYPES },
    NOT: [
      { type: 'TASK_DUE', actorId: null, createdAt: { lt: new Date(now.getTime() - DIGEST_TTL_MS) } },
      closedWhere(ctx),
    ],
  }
}

/**
 * Qué puede resolver la persona desde el panel, o null si solo se abre. Es para avisos
 * PENDIENTES (que ya pasaron por pendingActionWhere). Los permisos los vuelve a controlar
 * el endpoint de cada acción.
 *   - 'unblock': destrabar la tarea de su agente respondiéndole
 *   - 'reply':   comentar la tarea
 *   - 'leave' | 'benefit': aprobar o rechazar la solicitud
 *   - 'invite':  aceptar o rechazar la reunión
 */
function actionOf(n, task, userId, { canReviewLeave = false } = {}) {
  switch (n.type) {
    case 'BLOCKED':
      if (!task) return null
      return task.isAgentTask && task.userId === userId ? 'unblock' : 'reply'
    case 'TASK_COMMENT':
    case 'TASK_MENTION':
      return task ? 'reply' : null
    // Con actor es la vencida que delegó: se le puede preguntar a quien la tiene.
    case 'TASK_DUE':         return task && n.actorId ? 'reply' : null
    case 'VACATION_REQUEST': return canReviewLeave && n.vacationRequestId ? 'leave' : null
    case 'BENEFIT_REQUEST':  return canReviewLeave && n.benefitRequestId ? 'benefit' : null
    case 'CALENDAR_INVITE':  return 'invite'
    default:                 return null
  }
}

const SELF_CLOSING = ['TASK_DUE', 'CALENDAR_INVITE', 'WHATSAPP_CONNECTION', 'WHATSAPP_APP_INACTIVE', 'CALENDAR_CONNECTION']

/**
 * ¿Se cierra sola al resolverse? Entonces abrirla no la da por leída: mirar una solicitud
 * no es decidirla. Un bloqueo que solo es del equipo del proyecto no espera nada de la
 * persona, así que con verlo alcanza.
 */
function selfCloses(n, task, userId) {
  if (n.type === 'BLOCKED') return isUrgent(n, task, userId)
  if (n.type === 'VACATION_REQUEST') return !!n.vacationRequestId
  if (n.type === 'BENEFIT_REQUEST') return !!n.benefitRequestId
  return SELF_CLOSING.includes(n.type)
}

module.exports = { INFO_TYPES, URGENT_TYPES, bucketOf, isUrgent, closedWhere, pendingActionWhere, actionOf, selfCloses }
