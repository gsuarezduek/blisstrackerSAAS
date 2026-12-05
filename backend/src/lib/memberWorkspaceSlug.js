const prisma = require('./prisma')
const { isValidSlug } = require('./publicUrls')

/**
 * Slug de un workspace solo si existe y `userId` es miembro activo; si no, null.
 *
 * Para los links que se mandan por mail desde rutas que NO pasan por
 * `resolveWorkspace` (recuperar contraseña, reenviar la verificación): ahí el
 * header X-Workspace lo manda quien hace el pedido, y usarlo tal cual dejaba elegir
 * el host del link. Con null, `workspaceUrl` cae al host de la app.
 * Las rutas que sí pasan por `resolveWorkspace` usan `req.workspace.slug`.
 */
async function memberWorkspaceSlug(slug, userId) {
  if (!isValidSlug(slug) || !userId) return null
  const member = await prisma.workspaceMember.findFirst({
    where:  { userId, active: true, workspace: { slug } },
    select: { workspace: { select: { slug: true } } },
  })
  return member?.workspace.slug ?? null
}

module.exports = { memberWorkspaceSlug }
