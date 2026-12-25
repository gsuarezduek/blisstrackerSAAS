const router = require('express').Router()
const { auth } = require('../middleware/auth')
const { resolveWorkspace, salesGuard, workspaceAdminOnly } = require('../middleware/workspace')
const { requireFeatureFlag } = require('../lib/featureFlags')
const { salesWhatsappScope } = require('../middleware/whatsappScope')
const { buildScopedWhatsappRouter } = require('./whatsappScoped')

// WhatsApp de Ventas: autenticación + workspace + acceso al equipo comercial
// (mismo criterio que Ventas) + el feature flag `whatsapp` propio
// (independiente de `ventas` por su costo operativo real — BSP + tokens IA).
router.use(auth)
router.use(resolveWorkspace)
router.use(salesGuard)
router.use(requireFeatureFlag('whatsapp'))
// Ámbito Ventas (projectId null): el número y el bot de la agencia. Ver
// middleware/whatsappScope.js — deja req.waScope con la cuenta activa.
router.use(salesWhatsappScope)

// Conectar/desconectar (y el link de seguimiento) quedan para admin/owner: son
// credenciales sensibles del BSP, no una acción operativa del equipo comercial.
// El bot, las plantillas y las automatizaciones son herramientas del día a día:
// abiertas a cualquiera con salesGuard.
const openToSales = (req, res, next) => next()
router.use(buildScopedWhatsappRouter({ sales: true, manageNumber: workspaceAdminOnly, configure: openToSales }))

module.exports = router
