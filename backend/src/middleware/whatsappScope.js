const prisma = require('../lib/prisma')
const { activeAccount } = require('../lib/whatsappScope')

// Resuelve el ámbito de WhatsApp de la ruta y lo deja en `req.waScope`:
// `{ workspaceId, projectId, account }` (account = el número activo del ámbito,
// o null si todavía no se conectó). Va después de resolveWorkspace.
//  - /api/whatsapp/*: Ventas (`salesWhatsappScope`).
//  - las rutas de un proyecto: `projectWhatsappScope('projectId')`, que además
//    verifica que el proyecto sea del workspace.
// Toda ruta /conversations/:id/* valida contra este ámbito (assertConversation):
// con el id solo, desde Ventas se podría leer el chat de otro cliente.

function whatsappScope(resolveProjectId) {
  return async function resolveWhatsappScope(req, res, next) {
    try {
      const projectId = await resolveProjectId(req, res)
      if (projectId === undefined) return // ya respondió
      req.waScope = {
        workspaceId: req.workspace.id,
        projectId,
        account: await activeAccount(req.workspace.id, projectId),
      }
      next()
    } catch (err) { next(err) }
  }
}

const salesWhatsappScope = whatsappScope(() => null)

function projectWhatsappScope(param = 'projectId') {
  return whatsappScope(async (req, res) => {
    const id = Number(req.params[param])
    const project = Number.isInteger(id) && id > 0
      ? await prisma.project.findFirst({ where: { id, workspaceId: req.workspace.id }, select: { id: true } })
      : null
    if (!project) {
      res.status(404).json({ error: 'Proyecto no encontrado' })
      return undefined
    }
    return project.id
  })
}

module.exports = { whatsappScope, salesWhatsappScope, projectWhatsappScope }
