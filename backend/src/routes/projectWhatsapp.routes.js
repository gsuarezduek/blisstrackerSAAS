// WhatsApp por proyecto (/api/whatsapp-proyectos): un número y un bot por
// cliente, con su bandeja. Sección propia, no dentro de Marketing. Tres llaves,
// en este orden: el flag del workspace, el acceso por rol (Preferencias →
// Módulos) y la sección prendida en el proyecto (ficha → Ajustes).
// Ver "WhatsApp por proyecto" en docs/claude/whatsapp.md.
const router = require('express').Router()
const { auth } = require('../middleware/auth')
const { resolveWorkspace } = require('../middleware/workspace')
const { requireFeatureFlag } = require('../lib/featureFlags')
const { moduleAccessGuard } = require('../lib/moduleAccess')
const { requireProjectModulePrefix } = require('../middleware/projectPrivacy')
const { whatsappScope } = require('../middleware/whatsappScope')
const { canWrite } = require('../lib/projectAccess')
const { PROJECT_WHATSAPP_MODULE } = require('../lib/whatsappScope')
const { buildScopedWhatsappRouter } = require('./whatsappScoped')
const conversations = require('../controllers/whatsapp/conversations.controller')

router.use(auth, resolveWorkspace, requireFeatureFlag(PROJECT_WHATSAPP_MODULE), moduleAccessGuard(PROJECT_WHATSAPP_MODULE))

// Bandeja de todos los proyectos (solo listar).
router.get('/conversations', conversations.listProjectsInbox)

// Configurar el bot y las plantillas, y conectar o desconectar el número: el
// equipo del proyecto o un admin (mismo criterio que la ficha → Ajustes).
async function requireProjectWrite(req, res, next) {
  try {
    if (!(await canWrite(req, req.project.id))) {
      return res.status(403).json({ error: 'Solo el equipo del proyecto o un admin puede cambiar esto', code: 'PROJECT_WRITE_REQUIRED' })
    }
    next()
  } catch (err) { next(err) }
}

// Qué puede hacer quien mira (la pantalla esconde lo que daría 403).
router.get('/projects/:id/access', requireProjectModulePrefix('whatsapp'), async (req, res, next) => {
  try {
    res.json({ canConfigure: await canWrite(req, req.project.id) })
  } catch (err) { next(err) }
})

// Privacidad del proyecto y 404 PROJECT_MODULE_DISABLED en la misma lectura
// (deja req.project), después el ámbito del proyecto.
router.use(
  '/projects/:id',
  requireProjectModulePrefix('whatsapp'),
  whatsappScope(req => req.project.id),
  buildScopedWhatsappRouter({ sales: false, manageNumber: requireProjectWrite, configure: requireProjectWrite }),
)

module.exports = router
module.exports.requireProjectWrite = requireProjectWrite
