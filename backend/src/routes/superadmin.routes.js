const express = require('express')
const multer  = require('multer')
const router  = express.Router()
const { auth } = require('../middleware/auth')
const prisma = require('../lib/prisma')
// superadmin.controller.js se dividió en sub-controllers por responsabilidad
// (mismo patrón que controllers/tasks/ y controllers/content/): workspaces,
// billing, aiUsage, users, feedback y metrics.
const wsCtrl   = require('../controllers/superadmin/workspaces.controller')
const billing  = require('../controllers/superadmin/billing.controller')
const aiUsage  = require('../controllers/superadmin/aiUsage.controller')
const users    = require('../controllers/superadmin/users.controller')
const feedback = require('../controllers/superadmin/feedback.controller')
const metrics  = require('../controllers/superadmin/metrics.controller')
const ann   = require('../controllers/announcements.controller')
const av    = require('../controllers/avatars.controller')
const ff    = require('../controllers/featureFlags.controller')
const legal = require('../controllers/legal.controller')
const ps    = require('../controllers/platformSettings.controller')
const st    = require('../controllers/storage.controller')
const land  = require('../controllers/landing.controller')
const apt   = require('../controllers/apifyTokens.controller')
const serp  = require('../controllers/superadmin/serpApiUsage.controller')
const blog  = require('../controllers/blog.controller')
const ic    = require('../controllers/superadmin/invitationCodes.controller')
const mcpTok = require('../controllers/superadmin/mcpTokens.controller')
const { revalidateAfter } = require('../services/revalidateSite.service')

const AVATAR_MAX_MB = 2
const upload = multer({
  storage: multer.memoryStorage(),
  limits:  { fileSize: AVATAR_MAX_MB * 1024 * 1024 },
})

// Corre multer y traduce sus errores a respuestas claras para el usuario.
// Sin esto, exceder el límite cae en el handler global → 500 "Internal Server Error".
function uploadAvatar(req, res, next) {
  upload.single('image')(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          error: `La imagen supera el tamaño máximo de ${AVATAR_MAX_MB} MB. Probá con una más liviana o comprimila antes de subirla.`,
        })
      }
      return res.status(400).json({ error: `No se pudo subir la imagen: ${err.message}` })
    }
    if (err) return next(err)
    next()
  })
}

// Re-valida isSuperAdmin contra la DB (no confía ciegamente en el JWT, que puede
// vivir hasta 12h): si a alguien se le revoca el flag, pierde acceso de inmediato
// en vez de recién cuando expire su token.
async function superAdminOnly(req, res, next) {
  if (!req.user?.isSuperAdmin) {
    return res.status(403).json({ error: 'Acceso restringido a super administradores' })
  }
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.userId }, select: { isSuperAdmin: true } })
    if (!user?.isSuperAdmin) {
      return res.status(403).json({ error: 'Acceso restringido a super administradores' })
    }
    next()
  } catch (err) { next(err) }
}

router.use(auth)
router.use(superAdminOnly)

router.get('/stats',                    metrics.getStats)
router.get('/billing',                  billing.getBillingOverview)
router.get('/payments',                 billing.listPayments)
router.get('/workspaces',               wsCtrl.listWorkspaces)
router.get('/workspaces/:id',                  wsCtrl.getWorkspace)
router.patch('/workspaces/:id/status',         wsCtrl.updateWorkspaceStatus)
router.patch('/workspaces/:id/token-limit',    wsCtrl.updateTokenLimit)
router.patch('/workspaces/:id/storage-limit',  wsCtrl.updateStorageLimit)
router.patch('/workspaces/:id/storage-quotas', wsCtrl.updateStorageQuotas)
router.patch('/workspaces/:id/billing-exempt', wsCtrl.updateWorkspaceBillingExempt)
router.patch('/workspaces/:id/trial',          wsCtrl.extendTrial)
router.delete('/workspaces/:id',               wsCtrl.deleteWorkspace)
router.patch('/workspaces/:id/inactivity-exempt', wsCtrl.updateInactivityExempt)
router.delete('/workspaces/:id/deletion-request', wsCtrl.cancelWorkspaceDeletion)
router.get('/inactivity',              wsCtrl.getInactivity)
router.post('/impersonate',             wsCtrl.impersonate)
router.get('/feedback',                 feedback.listFeedback)
router.put('/feedback/:id/read',        feedback.markFeedbackRead)
router.get('/email-logs',               feedback.listEmailLogs)
router.get('/ai-tokens',                aiUsage.getAiTokenStats)
router.get('/mcp-tokens',               mcpTok.listAll)
router.get('/whatsapp-usage',           aiUsage.getWhatsappUsageStats)
router.get('/conversion-funnel',        metrics.getConversionFunnel)
router.get('/metrics',                  metrics.getMetrics)

// Usuarios (lista global cross-workspace)
router.get('/users',                    users.listUsers)
router.patch('/users/:id/toggle-active',        users.toggleUserActive)
router.patch('/users/:id/toggle-daily-insight', users.toggleUserDailyInsight)
router.patch('/users/:id/toggle-superadmin',    users.toggleUserSuperAdmin)

// ─── Revalidación del sitio público ───────────────────────────────────────────
// Todo lo que se edita acá abajo (contenido de la landing, logos de clientes,
// testimonios, posts del blog, legales y precios) lo muestra el sitio público, que lo
// tiene pre-renderizado y cacheado. Estos cuatro `use` le avisan después de cada
// escritura exitosa, así el cambio se ve al instante en vez de esperar el ISR.
// Van acá, antes de las rutas, porque un middleware sólo corre si se montó primero.
router.use('/settings', revalidateAfter({ tags: ['pricing'], paths: ['/', '/pricing'] }))
router.use('/legal',    revalidateAfter({ tags: ['legal'],   paths: ['/condiciones', '/privacidad'] }))
router.use('/blog',     revalidateAfter({ tags: ['blog'],    paths: ['/blog'] }))
router.use('/landing',  revalidateAfter({ tags: ['landing'], paths: ['/'] }))

// Configuración global de la plataforma
router.get('/settings',                 ps.listSettings)
router.put('/settings',                 ps.updateSettings)
router.get('/settings/log',             ps.listLog)
router.get('/settings/cleanup-preview', ps.previewCleanup)
router.post('/settings/cleanup-now',    ps.runCleanup)

// Almacenamiento (tamaño de la DB + limpieza de imágenes sociales huérfanas)
router.get('/storage',                       st.getStorage)
router.get('/storage/by-workspace',          st.getStorageByWorkspace)
router.get('/storage/history',               st.getStorageHistoryHandler)
router.post('/storage/cleanup-orphan-images', st.cleanupOrphanImagesHandler)

// Anuncios
router.get('/announcements',              ann.listAll)
router.post('/announcements',             ann.create)
router.patch('/announcements/:id',        ann.update)
router.patch('/announcements/:id/toggle', ann.toggle)
router.delete('/announcements/:id',       ann.remove)

// Códigos de invitación
router.get('/invitation-codes',        ic.list)
router.post('/invitation-codes',       ic.create)
router.patch('/invitation-codes/:id',  ic.update)
router.delete('/invitation-codes/:id', ic.remove)

// Feature Flags
router.get('/feature-flags',         ff.list)
router.post('/feature-flags',        ff.create)
router.patch('/feature-flags/:id',   ff.update)
router.delete('/feature-flags/:id',  ff.remove)

// Documentos legales
router.get('/legal/:key',  legal.getDocument)
router.put('/legal/:key',  legal.upsertDocument)

// Blog público
router.get('/blog',          blog.listAll)
router.post('/blog',         uploadAvatar, blog.create)
router.patch('/blog/:id',    uploadAvatar, blog.update)
router.delete('/blog/:id',   blog.remove)

// Avatares
router.get('/avatars',                      av.listAll)
router.post('/avatars',                     uploadAvatar, av.upload)
router.patch('/avatars/reorder',            av.reorder)
router.patch('/avatars/:id',                av.update)
router.patch('/avatars/:id/toggle',         av.toggle)
router.delete('/avatars/:id',               av.remove)

// Scraping (consumo de Apify + gestión de tokens)
router.get('/apify-tokens',              apt.listTokens)
router.post('/apify-tokens',             apt.createToken)
router.patch('/apify-tokens/reorder',    apt.reorderTokens)
router.patch('/apify-tokens/:id',        apt.updateToken)
router.patch('/apify-tokens/:id/toggle', apt.toggleToken)
router.delete('/apify-tokens/:id',       apt.deleteToken)
router.get('/apify-usage',               apt.getUsageStats)
router.get('/apify-accounts-usage',      apt.getAccountsUsage)

// Cuota de SerpAPI (plan + búsquedas restantes, en vivo) y nuestro consumo del mes
// atribuido por proyecto. No hay SerpUsageLog: se cuentan los artefactos que deja
// cada búsqueda (SerpSnapshot, ContentGap, ContentBrief).
router.get('/serpapi-usage',             serp.getSerpApiUsage)

// Landing (hero/video + empresas que confían) — misma restricción de tamaño que avatares,
// se reusa el wrapper uploadAvatar (mismo límite 2MB, mismo campo "image", mensaje genérico).
router.get('/landing/content',                       land.getContent)
router.put('/landing/content',                       land.updateContent)
router.get('/landing/trusted-companies',             land.listAllTrustedCompanies)
router.post('/landing/trusted-companies',            uploadAvatar, land.createTrustedCompany)
router.patch('/landing/trusted-companies/reorder',   land.reorderTrustedCompanies)
router.patch('/landing/trusted-companies/:id',       land.updateTrustedCompany)
router.patch('/landing/trusted-companies/:id/toggle', land.toggleTrustedCompany)
router.delete('/landing/trusted-companies/:id',      land.deleteTrustedCompany)
// Testimonios: foto opcional solo al crear (mismo criterio que trusted-companies:
// para reemplazarla, borrar y recrear el testimonio).
router.get('/landing/testimonials',                  land.listAllTestimonials)
router.post('/landing/testimonials',                 uploadAvatar, land.createTestimonial)
router.patch('/landing/testimonials/reorder',        land.reorderTestimonials)
router.patch('/landing/testimonials/:id',            land.updateTestimonial)
router.patch('/landing/testimonials/:id/toggle',     land.toggleTestimonial)
router.delete('/landing/testimonials/:id',           land.deleteTestimonial)

module.exports = router
