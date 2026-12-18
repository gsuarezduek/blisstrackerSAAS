// Fecha límite real de una tarea (Task.dueDate, "YYYY-MM-DD" en la zona del workspace).
//
// Criterio único de validación y del aviso de cambio. Lo usan el alta y la edición
// (tasks/lifecycle.controller.js), el endpoint propio PATCH /tasks/:id/due-date
// (tasks/organization.controller.js) y, vía esos endpoints, el MCP.
//
// Por qué un campo aparte de scheduledFor: scheduledFor dice cuándo APARECE la tarea
// (la esconde hasta ese día, el "tickler" de GTD); dueDate dice para cuándo TIENE que
// estar. No esconde nada: el Dashboard la pinta cada vez más fuerte a medida que se
// acerca, y el resumen diario (services/taskDueDigest.service.js) avisa lo que vence hoy
// y lo que ya venció. Detalle en docs/claude/tareas.md.

const { sendPushToUser } = require('../services/pushNotification.service')

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']

// "YYYY-MM-DD" que además es una fecha que existe (2026-02-30 no pasa).
function isYMD(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const [y, m, d] = s.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

// Valida el dueDate que llega en un body.
//   raw === undefined → { skip: true }  (el body no lo trae: no se toca)
//   raw null o ''     → { value: null } (sacar el vencimiento)
//   'YYYY-MM-DD'      → { value }       o { error } si no corresponde
// Reglas:
//   - No puede ser anterior a hoy, SALVO que sea la fecha que la tarea ya tiene: una
//     tarea vencida puede conservarla al editar otra cosa (el modal reenvía el campo).
//   - Si la tarea aparece más adelante (scheduledFor), no puede vencer antes de aparecer.
function parseDueDateInput(raw, { today, scheduledFor = null, current = null } = {}) {
  if (raw === undefined) return { skip: true }
  if (raw === null || raw === '') return { value: null }
  if (!isYMD(raw)) return { error: 'Fecha límite inválida (formato YYYY-MM-DD)' }
  if (raw < today && raw !== current) return { error: 'La fecha límite no puede ser anterior a hoy.' }
  if (scheduledFor && scheduledFor > today && raw < scheduledFor) {
    return { error: 'La fecha límite no puede ser anterior al día en que aparece la tarea.' }
  }
  return { value: raw }
}

// "12 dic" (con año si no es el de `today`). Sin pasar por Date/timezone: la fecha ya
// está en la zona del workspace y convertirla podría correrla un día.
function fmtDueShort(ymd, today = null) {
  if (!isYMD(ymd)) return ymd || ''
  const [y, m, d] = ymd.split('-').map(Number)
  const sameYear = !today || today.slice(0, 4) === String(y)
  return `${d} ${MONTHS[m - 1]}${sameYear ? '' : ` ${y}`}`
}

function shortDesc(description) {
  return description.length > 60 ? description.slice(0, 57) + '...' : description
}

// Texto del aviso de cambio (lo antecede el nombre de quien lo hizo, como el resto de
// los avisos de tarea con actor).
function dueChangeMessage(description, prev, next, today = null) {
  const desc = shortDesc(description)
  if (!next) return `le quitó la fecha límite a "${desc}"`
  if (!prev) return `le puso fecha límite a "${desc}": vence el ${fmtDueShort(next, today)}`
  return `cambió la fecha límite de "${desc}": ahora vence el ${fmtDueShort(next, today)} (antes el ${fmtDueShort(prev, today)})`
}

// A quién avisarle de un cambio de vencimiento: las dos partes de una tarea delegada
// (responsable y quien la creó para otra persona), menos quien hizo el cambio. Una tarea
// propia (createdById null) cambiada por su dueño no le avisa a nadie. Si la cambia un
// admin que no es ninguna de las dos partes, les avisa a las dos.
function dueChangeRecipients(task, actorId) {
  const parties = new Set([task.userId, task.createdById].filter(id => id != null))
  parties.delete(actorId)
  return parties
}

// Crea la notificación TASK_DUE_CHANGED (y el push) para quien corresponda. No avisa si
// el valor no cambió, ni si la tarea todavía no apareció (scheduledFor futuro): mismo
// criterio que el alta, que no notifica una tarea que el destinatario aún no ve.
async function notifyDueChange(prisma, { task, prev, next, actorId, actorName, workspaceId, today }) {
  if ((prev ?? null) === (next ?? null)) return
  if (task.scheduledFor && task.scheduledFor > today) return
  const recipients = dueChangeRecipients(task, actorId)
  if (recipients.size === 0) return
  const message = dueChangeMessage(task.description, prev, next, today)
  await prisma.notification.createMany({
    data: [...recipients].map(uid => ({
      userId: uid, actorId, taskId: task.id, projectId: task.projectId, workspaceId,
      type: 'TASK_DUE_CHANGED', message,
    })),
  })
  for (const uid of recipients) {
    sendPushToUser({ userId: uid, workspaceId, type: 'TASK_DUE_CHANGED', taskId: task.id, message: `${actorName} ${message}` }).catch(() => {})
  }
}

module.exports = { isYMD, parseDueDateInput, fmtDueShort, dueChangeMessage, dueChangeRecipients, notifyDueChange }
