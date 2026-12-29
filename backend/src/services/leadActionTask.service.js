const prisma = require('../lib/prisma')
const { privateTaskError } = require('../lib/projectAccess')
const { todayString } = require('../utils/dates')

// Crea (best-effort) la tarea futura del dashboard vinculada a una LeadAction recién
// creada. Requiere fecha (dueAt) y responsable (ownerId) en la acción, y un proyecto
// resuelto: el del cliente si el lead ya se convirtió, si no el configurado en
// Workspace.salesTasksProjectId. Nunca lanza: si falta algo, la acción queda igual
// guardada, solo sin tarea vinculada (no bloquea el alta).
// La descripción lleva el nombre de la empresa (`lead.company.name`): fuera de la vista
// de Ventas (ej. el Dashboard normal, donde el proyecto suele ser el genérico de tareas
// de Ventas y no dice a qué cliente corresponde) es la única pista de a quién se refiere.
async function createTaskForAction({ req, workspaceId, tz, lead, action, requesterId }) {
  if (!action.dueAt || !action.ownerId) return null

  let projectId = lead.convertedProjectId
  if (!projectId) {
    const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { salesTasksProjectId: true } })
    projectId = ws?.salesTasksProjectId || null
  }
  if (!projectId) return null

  const [project, member] = await Promise.all([
    prisma.project.findFirst({ where: { id: projectId, workspaceId, active: true }, select: { id: true, isPrivate: true } }),
    prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: action.ownerId } },
      select: { active: true },
    }),
  ])
  if (!project || !member?.active) return null
  // Proyecto privado: misma barrera que POST /api/tasks. Acá la tarea es opcional, así
  // que no corta el alta: la acción queda guardada sin tarea vinculada.
  if (await privateTaskError(req, project, action.ownerId)) return null

  const today = todayString(tz)
  const dueStr = action.dueAt.toLocaleDateString('en-CA', { timeZone: tz })
  const scheduledFor = dueStr > today ? dueStr : null // hoy/pasado = tarea normal, no futura

  const wdKey = { userId_workspaceId_date: { userId: action.ownerId, workspaceId, date: today } }
  let workDay = await prisma.workDay.findUnique({ where: wdKey })
  if (!workDay) {
    try {
      workDay = await prisma.workDay.create({ data: { userId: action.ownerId, workspaceId, date: today } })
    } catch (e) {
      if (e.code === 'P2002') workDay = await prisma.workDay.findUnique({ where: wdKey })
      else throw e
    }
  }
  if (!workDay) return null

  const companyName = lead.company?.name
  return prisma.task.create({
    data: {
      description: companyName ? `Ventas - ${companyName}: ${action.title}` : `Ventas - ${action.title}`,
      projectId:   project.id,
      userId:      action.ownerId,
      workDayId:   workDay.id,
      createdById: action.ownerId !== requesterId ? requesterId : null,
      scheduledFor,
      // La fecha de la acción es un vencimiento, no solo el día en que aparece: con
      // dueDate la tarea se pinta en el semáforo del Dashboard y entra al resumen diario
      // (lib/taskDueDate.js). Una acción con fecha pasada nace vencida, que es lo que es.
      dueDate:     dueStr,
    },
  })
}

module.exports = { createTaskForAction }
