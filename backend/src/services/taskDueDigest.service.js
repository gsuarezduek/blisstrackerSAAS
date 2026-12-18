// Resumen diario de vencimientos (Task.dueDate) — cron de las 8:00 en src/index.js.
//
// UNA notificación por persona y por día, agrupada ("Hoy vencen 2 tareas y tenés 1
// vencida"), no una por tarea: con varias tareas con fecha serían N campanazos cada
// mañana, el mismo criterio por el que tildar una subtarea no notifica a nadie.
//
// Además, a quien delegó una tarea (createdById) le llega UN aviso el día después de que
// venció sin completarse: es la pregunta "¿lo que encargué llega?", que el responsable
// no tiene por qué contestar solo. Va una sola vez porque solo mira lo que venció AYER.
//
// Idempotente: si el cron corre dos veces el mismo día (reinicio del proceso), no repite.
// Criterio de fechas, validación y aviso de cambios: lib/taskDueDate.js.

const prisma = require('../lib/prisma')
const { todayString } = require('../utils/dates')
const { sendPushToUser } = require('./pushNotification.service')

// Ventana para no repetir el aviso del día (cubre un segundo disparo del mismo día sin
// alcanzar el de mañana, que corre ~24 h después).
const DEDUP_HOURS = 20

function prevDay(ymd) {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10)
}

function shortDesc(description) {
  return description.length > 60 ? description.slice(0, 57) + '...' : description
}

function plural(n, one, many) { return n === 1 ? one : many }

// Texto del resumen. `single` = la única tarea del resumen (se nombra); con varias, solo
// los números — el detalle está en el Dashboard, con el semáforo.
function digestMessage({ dueToday, overdue, single }) {
  const named = single ? `: "${shortDesc(single.description)}"` : ''
  if (dueToday > 0 && overdue > 0) {
    return `Hoy ${plural(dueToday, 'vence 1 tarea', `vencen ${dueToday} tareas`)} y ${plural(overdue, 'tenés 1 vencida', `tenés ${overdue} vencidas`)}`
  }
  if (dueToday > 0) return `Hoy ${plural(dueToday, 'vence 1 tarea', `vencen ${dueToday} tareas`)}${named}`
  return `${plural(overdue, 'Tenés 1 tarea vencida', `Tenés ${overdue} tareas vencidas`)}${named}`
}

// Agrupa por responsable. Puro, testeado en tests/unit/taskDueDigest.test.js.
//   tasks: [{ id, userId, createdById, description, dueDate, projectId }]
//   → { digests: [{ userId, dueToday, overdue, single, message }],
//       delegated: [{ creatorId, task }] }  (vencidas AYER, de otra persona)
function buildDueDigest(tasks, today) {
  const yesterday = prevDay(today)
  const byUser = new Map()
  const delegated = []
  for (const t of tasks) {
    if (!t.dueDate || t.dueDate > today) continue
    if (!byUser.has(t.userId)) byUser.set(t.userId, [])
    byUser.get(t.userId).push(t)
    if (t.dueDate === yesterday && t.createdById != null && t.createdById !== t.userId) {
      delegated.push({ creatorId: t.createdById, task: t })
    }
  }
  const digests = []
  for (const [userId, list] of byUser) {
    const dueToday = list.filter(t => t.dueDate === today).length
    const overdue = list.length - dueToday
    const single = list.length === 1 ? list[0] : null
    digests.push({ userId, dueToday, overdue, single, message: digestMessage({ dueToday, overdue, single }) })
  }
  return { digests, delegated }
}

async function sendWorkspaceDueDigest(workspace) {
  const today = todayString(workspace.timezone)
  const since = new Date(Date.now() - DEDUP_HOURS * 3600 * 1000)

  const tasks = await prisma.task.findMany({
    where: {
      workDay: { workspaceId: workspace.id },
      status: { not: 'COMPLETED' },
      dueDate: { not: null, lte: today },
      // Una tarea que todavía no apareció no puede estar vencida (la validación lo
      // impide), pero si se reprogramó a mano, que no avise de algo que no se ve.
      OR: [{ scheduledFor: null }, { scheduledFor: { lte: today } }],
    },
    select: { id: true, userId: true, createdById: true, description: true, dueDate: true, projectId: true },
  })
  if (tasks.length === 0) return { sent: 0 }

  // Solo miembros activos (una persona dada de baja conserva sus tareas abiertas).
  const userIds = [...new Set(tasks.flatMap(t => [t.userId, t.createdById]).filter(id => id != null))]
  const active = new Set((await prisma.workspaceMember.findMany({
    where: { workspaceId: workspace.id, userId: { in: userIds }, active: true },
    select: { userId: true },
  })).map(m => m.userId))

  const { digests, delegated } = buildDueDigest(tasks, today)
  let sent = 0

  for (const d of digests) {
    if (!active.has(d.userId)) continue
    const already = await prisma.notification.findFirst({
      where: { userId: d.userId, workspaceId: workspace.id, type: 'TASK_DUE', actorId: null, createdAt: { gte: since } },
      select: { id: true },
    })
    if (already) continue
    await prisma.notification.create({
      data: {
        userId: d.userId, actorId: null, workspaceId: workspace.id, type: 'TASK_DUE', message: d.message,
        taskId: d.single?.id ?? null, projectId: d.single?.projectId ?? null,
      },
    })
    sendPushToUser({ userId: d.userId, workspaceId: workspace.id, type: 'TASK_DUE', taskId: d.single?.id, message: d.message }).catch(() => {})
    sent++
  }

  // A quien delegó: con el responsable como actor ("Ana tiene vencida …"), así se ve de
  // quién es sin repetirlo en el texto.
  for (const { creatorId, task } of delegated) {
    if (!active.has(creatorId)) continue
    const already = await prisma.notification.findFirst({
      where: { userId: creatorId, taskId: task.id, type: 'TASK_DUE', createdAt: { gte: since } },
      select: { id: true },
    })
    if (already) continue
    const message = `tiene vencida "${shortDesc(task.description)}", que le delegaste (vencía ayer)`
    await prisma.notification.create({
      data: {
        userId: creatorId, actorId: task.userId, workspaceId: workspace.id, type: 'TASK_DUE', message,
        taskId: task.id, projectId: task.projectId,
      },
    })
    sendPushToUser({ userId: creatorId, workspaceId: workspace.id, type: 'TASK_DUE', taskId: task.id, message: `Venció ayer sin completarse "${shortDesc(task.description)}", que delegaste` }).catch(() => {})
    sent++
  }
  return { sent }
}

async function sendAllDueDigests() {
  const workspaces = await prisma.workspace.findMany({
    where: { status: { in: ['active', 'trialing'] } },
    select: { id: true, timezone: true },
  })
  let total = 0
  for (const ws of workspaces) {
    try {
      const { sent } = await sendWorkspaceDueDigest(ws)
      total += sent
    } catch (err) {
      console.error(`[TaskDueDigest] workspace ${ws.id}:`, err.message)
    }
  }
  if (total > 0) console.log(`[TaskDueDigest] ${total} avisos de vencimiento enviados`)
  return { sent: total }
}

module.exports = { buildDueDigest, digestMessage, sendWorkspaceDueDigest, sendAllDueDigests }
