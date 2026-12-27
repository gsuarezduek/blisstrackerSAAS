const prisma = require('../lib/prisma')
const { resolveMentions } = require('../lib/mentions')
const { sendPushToUser } = require('../services/pushNotification.service')
const { isAdmin, isProjectMember } = require('../lib/projectAccess')
const { requestAgentId, requestAgentName } = require('./tasks/_shared')
const { formatAgentName } = require('../lib/agentTasks')
const { notifyAgentOfNewsInBackground } = require('../services/agentNotify.service')

// Mismo criterio "equipo = etiqueta, no barrera" que el resto del modelo de acceso a
// proyectos (ver ProjectAccess/Links/lecturas): cualquier miembro activo del workspace
// puede ver y comentar cualquier tarea, sin necesidad de ser ProjectMember. Solo se scopea
// por workspace (evita leer/comentar tareas de otro workspace vía ID).
//
// Excepción — proyecto privado (ver concepto "Proyectos privados"): ahí sí hace falta
// ser del equipo del proyecto o admin/owner, igual que el resto de su ficha.
async function getTaskWithAccess(req, taskId) {
  const task = await prisma.task.findFirst({
    where: { id: taskId, workDay: { workspaceId: req.workspace.id } },
    include: { project: true },
  })
  if (!task) return null
  if (task.project?.isPrivate && !isAdmin(req) && !(await isProjectMember(task.projectId, req.user.userId))) {
    return null
  }
  return task
}

const COMMENT_INCLUDE = {
  user: { select: { id: true, name: true, avatar: true } },
  agent: { select: { id: true, label: true } },
  reactions: { orderBy: { createdAt: 'asc' }, select: { id: true, emoji: true, userId: true, user: { select: { name: true } } } },
}

async function listComments(req, res, next) {
  try {
    const taskId = Number(req.params.id)
    const task = await getTaskWithAccess(req, taskId)
    if (!task) return res.status(403).json({ error: 'No tenés acceso a esta tarea' })

    const comments = await prisma.taskComment.findMany({
      where: { taskId },
      include: COMMENT_INCLUDE,
      orderBy: { createdAt: 'asc' },
    })
    res.json(comments)
  } catch (err) { next(err) }
}

async function addComment(req, res, next) {
  try {
    const taskId = Number(req.params.id)
    const userId = req.user.userId
    const workspaceId = req.workspace.id
    const { text } = req.body

    if (!text?.trim()) return res.status(400).json({ error: 'El comentario no puede estar vacío' })

    const task = await getTaskWithAccess(req, taskId)
    if (!task) return res.status(403).json({ error: 'No tenés acceso a esta tarea' })

    // Vía MCP: el comentario lo escribe el agente en nombre de su dueño (userId).
    const agentId = requestAgentId(req)
    const comment = await prisma.taskComment.create({
      data: { taskId, userId, agentId, agentName: requestAgentName(req), content: text.trim() },
      include: COMMENT_INCLUDE,
    })
    const agentName = agentId ? formatAgentName(comment.agent ?? { id: agentId }, comment.agentName) : null

    // Tarea de agente comentada por una PERSONA: queda como novedad pendiente en la
    // bandeja del agente ejecutor (GET /tasks/agent-updates). Es la única forma de que
    // se entere de una indicación o de una aprobación — a un agente MCP no le llega
    // ningún aviso, solo actúa cuando lo invocan. Si ya había una novedad sin ver, esta
    // la reemplaza: la bandeja devuelve igual el estado actual de la tarea y sus últimos
    // comentarios, así que no se pierde nada. Lo que comenta un agente no la marca (ya
    // lo sabe), tampoco en una tarea humana (ahí hay notificaciones de verdad).
    if (task.isAgentTask && !agentId) {
      await prisma.task.update({
        where: { id: taskId },
        data: { agentUpdateAt: new Date(), agentUpdateKind: 'comment' },
      })
      // Y el empujón por los canales de salida, si ese agente tiene alguno configurado
      // (ver services/agentNotify.service.js). En segundo plano, no bloquea la respuesta.
      notifyAgentOfNewsInBackground({ event: 'task.comment', task, workspaceId })
    }

    const desc = task.description.length > 60 ? task.description.slice(0, 57) + '...' : task.description

    // Contra miembros activos del workspace, no solo del equipo del proyecto — cualquiera
    // puede ser mencionado y notificado en un comentario, mismo criterio que la mención
    // en la descripción de la tarea (ver resolveTaskMentions en tasks.controller.js).
    // Excepción — proyecto privado: acotado al equipo + admin/owner, para no notificar
    // (ni dejar un link muerto) a alguien que no puede abrir la tarea.
    let mentionedUserIds = new Set()

    if (text.includes('@')) {
      let where = { workspaceId, active: true }
      if (task.project?.isPrivate) {
        const teamRows = await prisma.projectMember.findMany({ where: { projectId: task.projectId }, select: { userId: true } })
        where = { workspaceId, active: true, OR: [{ role: { in: ['admin', 'owner'] } }, { userId: { in: teamRows.map(m => m.userId) } }] }
      }
      const wsMembers = await prisma.workspaceMember.findMany({
        where,
        include: { user: { select: { id: true, name: true } } },
      })
      mentionedUserIds = resolveMentions(text, wsMembers.map(m => m.user), userId)
    }

    if (mentionedUserIds.size > 0) {
      const mentionMessage = agentId ? `te mencionó (vía su agente «${agentName}») en "${desc}"` : `te mencionó en "${desc}"`
      await prisma.notification.createMany({
        data: Array.from(mentionedUserIds).map(uid => ({
          userId:      uid,
          actorId:     userId,
          taskId:      task.id,
          taskCommentId: comment.id,
          projectId:   task.projectId,
          workspaceId,
          type:        'TASK_MENTION',
          message:     mentionMessage,
        })),
      })
      for (const uid of mentionedUserIds) {
        sendPushToUser({ userId: uid, workspaceId, type: 'TASK_MENTION', taskId: task.id, message: `${req.user.name} ${mentionMessage}` }).catch(() => {})
      }
    }

    const prevCommenters = await prisma.taskComment.findMany({
      where: { taskId, userId: { not: userId }, id: { not: comment.id } },
      select: { userId: true },
      distinct: ['userId'],
    })

    // Seguidores de la tarea (sección Seguimiento): reciben aviso de comentario.
    const followers = await prisma.taskFollow.findMany({
      where: { taskId, userId: { not: userId } },
      select: { userId: true },
    })

    const toNotify = new Set()
    if (task.userId !== userId && !mentionedUserIds.has(task.userId)) toNotify.add(task.userId)
    for (const c of prevCommenters) {
      if (!mentionedUserIds.has(c.userId)) toNotify.add(c.userId)
    }
    for (const f of followers) {
      if (!mentionedUserIds.has(f.userId)) toNotify.add(f.userId)
    }

    // Comentario de un agente: el dueño también se entera (en el resto de los casos
    // nadie se autonotifica), con un aviso autocontenido sin actor — mismo criterio que
    // el bloqueo de una tarea de agente.
    if (agentId) {
      const ownerMessage = `Tu agente «${agentName}» comentó en "${desc}"`
      await prisma.notification.create({
        data: { userId, actorId: null, taskId: task.id, taskCommentId: comment.id, projectId: task.projectId, workspaceId, type: 'TASK_COMMENT', message: ownerMessage },
      })
      sendPushToUser({ userId, workspaceId, type: 'TASK_COMMENT', taskId: task.id, message: ownerMessage }).catch(() => {})
    }

    if (toNotify.size > 0) {
      const commentMessage = agentId ? `comentó (vía su agente «${agentName}») en "${desc}"` : `comentó en "${desc}"`
      await prisma.notification.createMany({
        data: Array.from(toNotify).map(uid => ({
          userId:      uid,
          actorId:     userId,
          taskId:      task.id,
          taskCommentId: comment.id,
          projectId:   task.projectId,
          workspaceId,
          type:        'TASK_COMMENT',
          message:     commentMessage,
        })),
      })
      for (const uid of toNotify) {
        sendPushToUser({ userId: uid, workspaceId, type: 'TASK_COMMENT', taskId: task.id, message: `${req.user.name} ${commentMessage}` }).catch(() => {})
      }
    }

    res.status(201).json(comment)
  } catch (err) { next(err) }
}

// Reacciones con emoji sobre un comentario — mismo criterio que las reacciones del chat
// interno (chat.controller.js toggleReaction): abierto a cualquier miembro con acceso a
// la tarea (no solo el autor del comentario), sin catálogo fijo, toggle por
// (comentario, usuario, emoji).
async function toggleReaction(req, res, next) {
  try {
    const taskId = Number(req.params.id)
    const commentId = Number(req.params.commentId)
    const userId = req.user.userId
    const workspaceId = req.workspace.id
    const emoji = (req.body?.emoji || '').trim()
    if (!emoji || emoji.length > 32) return res.status(400).json({ error: 'Emoji inválido' })

    const task = await getTaskWithAccess(req, taskId)
    if (!task) return res.status(403).json({ error: 'No tenés acceso a esta tarea' })

    const comment = await prisma.taskComment.findFirst({ where: { id: commentId, taskId } })
    if (!comment) return res.status(404).json({ error: 'Comentario no encontrado' })

    const existingReaction = await prisma.taskCommentReaction.findUnique({
      where: { commentId_userId_emoji: { commentId, userId, emoji } },
    })
    if (existingReaction) {
      await prisma.taskCommentReaction.delete({ where: { id: existingReaction.id } })
    } else {
      await prisma.taskCommentReaction.create({ data: { workspaceId, commentId, userId, emoji } })
    }

    const updated = await prisma.taskComment.findUnique({ where: { id: commentId }, include: COMMENT_INCLUDE })
    res.json(updated)
  } catch (err) { next(err) }
}

// getTaskWithAccess se exporta para el checklist de subtareas (tasks/checklist.controller.js),
// que usa el mismo criterio de acceso que los comentarios — mismo motivo por el que
// projectFiles.controller.js exporta shapeItem/assertWithinQuota.
module.exports = { listComments, addComment, toggleReaction, getTaskWithAccess }
