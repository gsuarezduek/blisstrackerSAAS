// FUENTE ÚNICA de qué pide cada notificación. El panel tiene dos pestañas:
//   - 'action' → "Para vos": espera algo de la persona. Es lo único que suma al número.
//   - 'info'   → "Para enterarte": se lee y listo, sin número.
//
// Solo se listan los informativos: un tipo nuevo que nadie clasificó cae en "Para vos",
// así un olvido se nota (suma de más) en vez de esconder el aviso.
const INFO_TYPES = [
  'COMPLETED', 'STARTED', 'UNBLOCKED', 'ADDED_TO_PROJECT', 'GAME_LAUNCHED',
  'CONTENT_APPROVED', 'PORTAL_CLIENT_LOGIN', 'LEGAJO_UPDATED', 'MAILING_LAUNCHED',
  'WHATSAPP_BOT_CHANGED',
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
 * `where` de "Para vos" sin leer. Lo comparten el panel y el punto de los otros
 * workspaces, para que digan lo mismo.
 *
 * El resumen diario de vencimientos (TASK_DUE sin actor) dice "hoy": pasado un día es
 * mentira y además llega uno nuevo, así que deja de contar.
 */
function pendingActionWhere(now = new Date()) {
  return {
    read: false,
    type: { notIn: INFO_TYPES },
    NOT: { type: 'TASK_DUE', actorId: null, createdAt: { lt: new Date(now.getTime() - DIGEST_TTL_MS) } },
  }
}

module.exports = { INFO_TYPES, URGENT_TYPES, bucketOf, isUrgent, pendingActionWhere }
