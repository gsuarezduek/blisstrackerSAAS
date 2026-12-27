const express = require('express')
const router  = express.Router()
const {
  getPortalBranding,
  getPortalData,
  getPortalReport,
  requestLoginCode,
  verifyLoginCode,
  magicLogin,
  getLiveData,
  refreshLiveData,
  servePortalBanner,
} = require('../controllers/clientPortal.controller')
const { serveContentAsset } = require('../controllers/contentAssets.controller')
const {
  listPortalPieces,
  getPortalPiece,
  approvePiece,
  requestChanges,
  addPortalComment,
  updatePortalCopy,
} = require('../controllers/contentPortal.controller')
const {
  listPortalFiles,
  searchPortalFiles,
  portalFileSignedUrl,
  downloadPortalFile,
} = require('../controllers/clientPortalFiles.controller')
const { clientPortalAuth } = require('../middleware/clientPortalAuth')
const { requirePortalWhatsapp } = require('../middleware/portalWhatsapp')
const portalWhatsapp = require('../controllers/whatsapp/portal.controller')
const multer = require('multer')

// Documentos del bot desde el portal: mismo tope que la subida del equipo
// (whatsappBotDocument.service valida además el tamaño configurado).
const BOT_DOC_MAX_MB = 16
const botDocUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: BOT_DOC_MAX_MB * 1024 * 1024 } })
function uploadBotDoc(req, res, next) {
  botDocUpload.single('file')(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `El archivo supera el máximo de ${BOT_DOC_MAX_MB} MB.` })
      return res.status(400).json({ error: `No se pudo subir el archivo: ${err.message}` })
    }
    if (err) return next(err)
    next()
  })
}

// Sin auth — SOLO branding (nombre de proyecto + logo/color) para pintar la
// pantalla de login previa. Todo lo demás del portal (Informes, Briefs,
// Contenido, Datos en vivo) exige loguearse primero — ver getPortalData.
router.get('/client-portal/:slug/branding', getPortalBranding)
router.get('/client-portal-banner/:slug',   servePortalBanner)
router.post('/client-portal/:slug/live/request-code', requestLoginCode)
router.post('/client-portal/:slug/live/verify-code',  verifyLoginCode)
router.post('/client-portal/:slug/live/magic-login',  magicLogin)

// Sin auth — asset de una pieza de Contenido, servido por publicId no adivinable
// (mismo criterio que /api/social-image/:id). Vive acá y no en publicReport.routes.js
// porque el módulo Contenido cuelga del portal de cliente, no de los informes.
router.get('/content-asset/:publicId', serveContentAsset)

// Requieren el JWT de propósito acotado emitido tras el código OTP
router.get('/client-portal/:slug',                clientPortalAuth, getPortalData)
router.get('/client-portal/:slug/reports/:token',  clientPortalAuth, getPortalReport)
router.get('/client-portal/:slug/live',            clientPortalAuth, getLiveData)
router.post('/client-portal/:slug/live/refresh',   clientPortalAuth, refreshLiveData)

// Contenido — aprobación de piezas desde el portal. Mismo JWT; identidad de
// contacto (req.clientPortalContact) y el flag `contenido` se chequean dentro
// de cada handler (ver contentPortal.controller.js: assertContentAccess).
router.get ('/client-portal/:slug/content',                    clientPortalAuth, listPortalPieces)
router.get ('/client-portal/:slug/content/:pid',                clientPortalAuth, getPortalPiece)
router.post('/client-portal/:slug/content/:pid/approve',        clientPortalAuth, approvePiece)
router.post('/client-portal/:slug/content/:pid/request-changes', clientPortalAuth, requestChanges)
router.post ('/client-portal/:slug/content/:pid/comments',       clientPortalAuth, addPortalComment)
router.patch('/client-portal/:slug/content/:pid/copy',           clientPortalAuth, updatePortalCopy)

// Archivos — vista de solo lectura del mismo repositorio (ProjectFile) que ve
// el equipo interno. Gateado por ProjectClientPortal.showFiles + Project.filesEnabled
// (chequeados dentro de cada handler, ver clientPortalFiles.controller.js).
router.get('/client-portal/:slug/files',                  clientPortalAuth, listPortalFiles)
router.get('/client-portal/:slug/files/search',            clientPortalAuth, searchPortalFiles)
router.get('/client-portal/:slug/files/:fileId/signed-url', clientPortalAuth, portalFileSignedUrl)
router.get('/client-portal/:slug/files/:fileId/download',  clientPortalAuth, downloadPortalFile)

// WhatsApp del proyecto (Fase 6 de "WhatsApp por proyecto"): bandeja y bot.
// Llaves y permiso del contacto en middleware/portalWhatsapp.js. Los adjuntos se
// ven por /api/public/whatsapp-media/:id, la misma URL no adivinable del equipo.
const waInbox = [clientPortalAuth, requirePortalWhatsapp('whatsappInbox')]
const waBot   = [clientPortalAuth, requirePortalWhatsapp('whatsappBot')]
router.get  ('/client-portal/:slug/whatsapp',                            clientPortalAuth, requirePortalWhatsapp('any'), portalWhatsapp.getSummary)
router.get  ('/client-portal/:slug/whatsapp/conversations',              ...waInbox, portalWhatsapp.listConversations)
router.get  ('/client-portal/:slug/whatsapp/conversations/:id/messages', ...waInbox, portalWhatsapp.getMessages)
router.post ('/client-portal/:slug/whatsapp/conversations/:id/messages', ...waInbox, portalWhatsapp.sendMessage)
router.patch('/client-portal/:slug/whatsapp/conversations/:id/bot',      ...waInbox, portalWhatsapp.setBot)
router.get  ('/client-portal/:slug/whatsapp/bot',                        ...waBot, portalWhatsapp.getBot)
router.put  ('/client-portal/:slug/whatsapp/bot',                        ...waBot, portalWhatsapp.saveBot)
router.post ('/client-portal/:slug/whatsapp/bot/test',                   ...waBot, portalWhatsapp.testBot)
router.get  ('/client-portal/:slug/whatsapp/bot/usage',                  ...waBot, portalWhatsapp.getUsage)
router.get  ('/client-portal/:slug/whatsapp/bot/documents',              ...waBot, portalWhatsapp.listDocuments)
router.post ('/client-portal/:slug/whatsapp/bot/documents',              ...waBot, uploadBotDoc, portalWhatsapp.uploadDocument)
router.delete('/client-portal/:slug/whatsapp/bot/documents/:docId',      ...waBot, portalWhatsapp.deleteDocument)

module.exports = router
