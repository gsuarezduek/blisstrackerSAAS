/**
 * Cerrar (completar) una tarea desde cualquier estado, siempre igual.
 *
 * Había cuatro caminos que completaban tareas y solo uno lo hacía bien
 * (`completeTask` de tasks/lifecycle.controller.js). Los otros —"Enviar al
 * dashboard" de Contenido, resolver una próxima acción de Ventas y desactivar
 * a un miembro con "completar sus tareas"— ponían `completedAt` sin sumar la
 * pausa en curso: una tarea trabajada 30 minutos y pausada 5 días se cerraba
 * con 5 días de "trabajo" (8 h con el tope de entonces). El de desactivar,
 * además, dejaba la sesión abierta.
 *
 * - PAUSED / BLOCKED: el tramo desde `pausedAt` hasta ahora es pausa, no trabajo
 *   (mismo criterio que reanudar).
 * - PENDING (nunca se empezó): `startedAt` = ahora, así dura 0 y las métricas que
 *   filtran `startedAt: not null` la ven.
 * - Siempre: COMPLETED, `completedAt` = ahora, sin `pausedAt` ni motivo de bloqueo,
 *   y la sesión abierta (si hay) se cierra en `now`.
 */

/** Los datos de `task.update` para completarla. `task` trae status, pausedAt y startedAt. */
function completionData(task, now = new Date()) {
  const data = { status: 'COMPLETED', completedAt: now, pausedAt: null, blockedReason: null }
  if ((task.status === 'PAUSED' || task.status === 'BLOCKED') && task.pausedAt) {
    const pausedMs = now.getTime() - new Date(task.pausedAt).getTime()
    data.pausedMinutes = { increment: Math.max(0, Math.round(pausedMs / 60000)) }
  }
  if (task.status === 'PENDING' || !task.startedAt) data.startedAt = now
  return data
}

/**
 * Completa la tarea y cierra su sesión abierta. `db` es prisma o un cliente de
 * transacción. `extraData` se suma al update (ej. `isBacklog: false`). No hace
 * nada si ya estaba completada.
 */
async function closeTask(db, task, { now = new Date(), extraData = {} } = {}) {
  if (task.status === 'COMPLETED') return false
  await db.task.update({ where: { id: task.id }, data: { ...completionData(task, now), ...extraData } })
  await db.taskSession.updateMany({ where: { taskId: task.id, endedAt: null }, data: { endedAt: now } })
  return true
}

/** Cierra la sesión abierta de varias tareas (al pausarlas en bloque). */
async function closeOpenSessions(db, taskIds, now = new Date()) {
  if (!taskIds.length) return
  await db.taskSession.updateMany({ where: { taskId: { in: taskIds }, endedAt: null }, data: { endedAt: now } })
}

/**
 * Cron de medianoche: pausa toda tarea en curso y cierra toda sesión abierta. Si una
 * sesión cruza la medianoche sin cerrarse, el tiempo trabajado (la suma de
 * TaskSession) se infla con horas no trabajadas. `autoClosed`: la cerró el sistema,
 * no la persona — al volver, la app le pregunta cuánto trabajó de verdad
 * (controllers/tasks/sessionReview.controller.js).
 */
async function autoPauseAll(db, now = new Date()) {
  const [{ count }] = await db.$transaction([
    db.task.updateMany({ where: { status: 'IN_PROGRESS' }, data: { status: 'PAUSED', pausedAt: now } }),
    db.taskSession.updateMany({ where: { endedAt: null }, data: { endedAt: now, autoClosed: true } }),
  ])
  return { count }
}

module.exports = { completionData, closeTask, closeOpenSessions, autoPauseAll }
