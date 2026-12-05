const prisma = require('./prisma')
const { canWrite } = require('./projectAccess')

// Criterio único de acceso a un canal del chat. Lo usan las rutas HTTP
// (chat.controller.js `assertChannelAccess`) y el tiempo real (lib/socket.js
// `join-channel` y `voice:join`): si cada uno tuviera su copia, el socket dejaría
// entrar a una sala que por HTTP está cerrada y recibiría sus mensajes en vivo.
//
// `req` es el de Express o uno mínimo con la misma forma
// (`{ user: { userId }, workspaceMember }`). El rol sale de `workspaceMember`,
// que viene de la base, nunca del JWT.
//
// Devuelve null si puede entrar, o `{ status, error, code }` si no.
function isAdminMember(req) {
  return req.workspaceMember?.role === 'admin' || req.workspaceMember?.role === 'owner'
}

async function channelAccessError(req, channel) {
  // Canal privado (ChatChannel.isPrivate): solo admin/owner del workspace.
  if (channel.isPrivate && !isAdminMember(req)) {
    return { status: 403, error: 'Este canal es privado — solo lo ven los administradores', code: 'CHANNEL_PRIVATE' }
  }
  // Canal de un proyecto privado: lo ve el equipo del proyecto (ProjectMember)
  // además de admin/owner, igual que el resto de su ficha. Se mira el proyecto
  // siempre que haya projectId, no solo con kind === 'project'.
  if (channel.projectId && !isAdminMember(req)) {
    const project = await prisma.project.findUnique({ where: { id: channel.projectId }, select: { isPrivate: true } })
    if (project?.isPrivate && !(await canWrite(req, channel.projectId))) {
      return { status: 403, error: 'El proyecto de este canal es privado — solo lo ve su equipo', code: 'PROJECT_PRIVATE' }
    }
  }
  return null
}

module.exports = { channelAccessError, isAdminMember }
