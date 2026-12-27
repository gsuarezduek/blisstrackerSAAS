// Avisa al navegador de cada destinatario que tiene notificaciones nuevas.
//
// Se engancha en el cliente de Prisma (lib/prisma.js) y no en cada lugar que crea una
// Notification: son más de 50, y la mayoría no emitía nada, así que el panel recién se
// enteraba al siguiente polling. El evento no lleva contenido: el cliente vuelve a pedir
// la lista. Es distinto de `notification:new`, que usan el chat y otros con datos propios.
//
// Dentro de una transacción se emite antes del commit; el cliente espera ~1 s para pedir.
function recipientsOf(data) {
  const rows = Array.isArray(data) ? data : [data]
  const seen = new Map()
  for (const r of rows) {
    if (r?.userId && r?.workspaceId) seen.set(`${r.userId}:${r.workspaceId}`, { userId: r.userId, workspaceId: r.workspaceId })
  }
  return [...seen.values()]
}

function emitNotificationsChanged(data) {
  try {
    // Carga diferida: lib/socket requiere lib/prisma.
    const { emitTo } = require('./socket')
    for (const { userId, workspaceId } of recipientsOf(data)) {
      emitTo(`user:${userId}`, 'notification:changed', { workspaceId })
    }
  } catch (err) { console.error('[notificaciones] emit error:', err.message) }
}

async function runAndEmit({ args, query }) {
  const result = await query(args)
  emitNotificationsChanged(args.data)
  return result
}

/**
 * Da por leídos los avisos cuyo motivo se acaba de resolver y le avisa al navegador de
 * cada persona que los tenía. El panel ya los deduce cerrados (closedWhere); esto es para
 * que desaparezcan al momento, y para que un bloqueo viejo no reviva si la tarea se vuelve
 * a bloquear. Best-effort: nunca hace fallar la acción que lo dispara.
 */
async function closeNotifications(where) {
  try {
    const prisma = require('./prisma')
    const open = await prisma.notification.findMany({
      where: { ...where, read: false }, select: { id: true, userId: true, workspaceId: true },
    })
    if (open.length === 0) return
    await prisma.notification.updateMany({ where: { id: { in: open.map(n => n.id) } }, data: { read: true } })
    emitNotificationsChanged(open)
  } catch (err) { console.error('[notificaciones] error al cerrar avisos:', err.message) }
}

const notificationExtension = {
  name: 'notification-realtime',
  query: { notification: { create: runAndEmit, createMany: runAndEmit } },
}

module.exports = { notificationExtension, recipientsOf, emitNotificationsChanged, closeNotifications }
