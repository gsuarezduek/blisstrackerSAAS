const prisma = require('./prisma')

// Admin/owner del workspace actual (según el rol real de su membership).
function isAdmin(req) {
  const m = req.workspaceMember
  return m?.role === 'admin' || m?.role === 'owner'
}

async function isProjectMember(projectId, userId) {
  const member = await prisma.projectMember.findUnique({
    where: { projectId_userId: { projectId, userId } },
  })
  return !!member
}

// Escritura sobre un proyecto: admin/owner del workspace, o miembro del equipo
// del proyecto (ProjectMember). Mismo criterio en saveInfo/saveLinks,
// briefs, meetings y el portal de cliente. La Situación (saveSituation) es la
// excepción: la puede editar cualquier miembro del workspace.
//
// Es también el criterio de ACCESO a un proyecto privado (ver concepto
// "Proyectos privados"): admin/owner o equipo ven la ficha completa, el resto
// del workspace no — por eso lo reusan tanto las escrituras de siempre como el
// guard de lectura `requireProjectAccess` en projects.routes.js.
async function canWrite(req, projectId) {
  if (isAdmin(req)) return true
  return isProjectMember(projectId, req.user.userId)
}

// Filtra tareas de proyectos privados que QUIEN MIRA no puede ver — ver concepto
// "Proyectos privados". Nació en users.controller.js para el perfil de una persona y se
// movió acá cuando la ficha del agente pasó a necesitar la misma defensa: una ficha que
// lista tareas es un atajo para leer lo que Actividad ya enmascara, y tener dos copias
// de este filtro es tener una que algún día se olvida de actualizar.
//
// `taskLists` es un array de listas (se filtran todas con una sola consulta de
// membresías) y devuelve las mismas listas filtradas, en el mismo orden. Las tareas
// necesitan traer `project: { isPrivate }` y `projectId` en el select.
async function filterVisibleTasks(req, taskLists) {
  if (isAdmin(req)) return taskLists
  const all = taskLists.flat()
  const privateIds = [...new Set(all.filter(t => t.project?.isPrivate).map(t => t.projectId))]
  if (privateIds.length === 0) return taskLists
  const memberships = await prisma.projectMember.findMany({
    where: { projectId: { in: privateIds }, userId: req.user.userId },
    select: { projectId: true },
  })
  const accessibleIds = new Set(memberships.map(m => m.projectId))
  const canSee = t => !t.project?.isPrivate || accessibleIds.has(t.projectId)
  return taskLists.map(list => list.filter(canSee))
}

// Filtro de Prisma sobre Project para listados y agregados entre proyectos: un
// proyecto privado solo aparece para admin/owner o su equipo (mismo criterio que
// `canWrite` y el gate por proyecto). Se compone dentro de un filtro de proyecto:
//   `project: { active: true, ...visibleProjectWhere(req) }`
// o en la raíz de un `prisma.project.findMany`. Usa `OR`: no combinarlo con otro
// `OR` en el mismo nivel (lo pisaría); en ese caso, envolverlo en un `AND`.
function visibleProjectWhere(req) {
  if (isAdmin(req)) return {}
  return { OR: [{ isPrivate: false }, { members: { some: { userId: req.user.userId } } }] }
}

// Quien RECIBE una tarea de un proyecto privado tiene que poder abrirlo: equipo del
// proyecto o admin/owner del workspace. Lo usan privateTaskError y los caminos del
// sistema sin `req` (cierre automático de una reunión).
async function canOpenPrivateProject(workspaceId, projectId, userId) {
  const [member, wsMember] = await Promise.all([
    prisma.projectMember.findUnique({ where: { projectId_userId: { projectId, userId } } }),
    prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId, userId } }, select: { role: true } }),
  ])
  return !!member || wsMember?.role === 'admin' || wsMember?.role === 'owner'
}

// Barrera única para crear o asignar una tarea en un proyecto privado (ver concepto
// "Proyectos privados"). La usan POST /api/tasks, la edición de una tarea, las
// reuniones del proyecto (participantes y to-dos), "Enviar al dashboard" de Contenido,
// los to-dos de EOS y las acciones de Ventas. Antes solo la tenía `create` y los demás
// caminos le dejaban a alguien de afuera del equipo una tarea que no podía abrir.
//
// - Quien hace el pedido, si no es admin/owner, tiene que ser del equipo → 403.
// - Quien la recibe, si es otra persona, tiene que poder abrir el proyecto → 400.
// `project` necesita `{ id, isPrivate }`. Devuelve null o `{ status, error, code }`.
async function privateTaskError(req, project, assigneeId = null) {
  if (!project?.isPrivate || isAdmin(req)) return null
  const requesterId = req.user.userId
  if (!(await isProjectMember(project.id, requesterId))) {
    return { status: 403, error: 'Este proyecto es privado: no formás parte del equipo', code: 'PROJECT_PRIVATE' }
  }
  if (assigneeId != null && assigneeId !== requesterId && !(await canOpenPrivateProject(req.workspace.id, project.id, assigneeId))) {
    return { status: 400, error: 'Este proyecto es privado: la persona asignada debe ser del equipo del proyecto', code: 'ASSIGNEE_NOT_IN_TEAM' }
  }
  return null
}

module.exports = {
  isAdmin, canWrite, isProjectMember, filterVisibleTasks, visibleProjectWhere,
  canOpenPrivateProject, privateTaskError,
}
