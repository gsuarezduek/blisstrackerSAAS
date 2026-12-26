// Rutas de un ámbito de WhatsApp (Ventas o un proyecto), con los MISMOS
// controllers para los dos: cambian solo los permisos y lo que es de Ventas.
// Las montan whatsapp.routes.js (/api/whatsapp, Ventas) y
// projectWhatsapp.routes.js (/api/whatsapp-proyectos/projects/:id). Antes de
// esto ya tiene que correr el middleware de ámbito (middleware/whatsappScope.js),
// que deja req.waScope. Ver "WhatsApp por proyecto" en docs/claude/whatsapp.md.
const express = require('express')
const multer  = require('multer')

const account = require('../controllers/whatsapp/account.controller')
const conversations = require('../controllers/whatsapp/conversations.controller')
const bot = require('../controllers/whatsapp/bot.controller')
const templates = require('../controllers/whatsapp/templates.controller')
const automation = require('../controllers/whatsappAutomation.controller')
const { humanOnly } = require('../middleware/humanOnly')

// Conectar, desconectar o editar el número (credenciales de Meta/Chakra) lo hace
// una persona: vía MCP es 403 HUMAN_ONLY aunque el dueño del token pueda.
const NUMBER_HUMAN_ONLY = humanOnly('Conectar, desconectar o editar el número de WhatsApp lo hace una persona desde la app.')

// MVP: 16MB cubre imagen/audio/video reales de WhatsApp; documentos grandes
// (Meta permite hasta 100MB) no están soportados por este endpoint todavía —
// ver nota en conversations.controller.js sendMedia.
const MEDIA_MAX_MB = 16
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MEDIA_MAX_MB * 1024 * 1024 } })

// Corre multer y traduce sus errores a respuestas claras (sin esto, exceder el
// límite cae en el handler global → 500). Mismo patrón que profile.routes.js.
function uploadFile(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: `El archivo supera el máximo de ${MEDIA_MAX_MB} MB.` })
      }
      return res.status(400).json({ error: `No se pudo subir el archivo: ${err.message}` })
    }
    if (err) return next(err)
    next()
  })
}

/**
 * @param {object} opts
 * @param {boolean} opts.sales  true = Ventas: suma lo que es solo del CRM
 *   (vincular/crear contacto, atribución, link de seguimiento, automatizaciones).
 * @param {Function} opts.manageNumber  guard de conectar/desconectar el número.
 * @param {Function} opts.configure  guard de configurar el bot y las plantillas.
 */
function buildScopedWhatsappRouter({ sales, manageNumber, configure }) {
  const router = express.Router()

  router.get('/account',    account.getAccount)
  router.post('/account',   NUMBER_HUMAN_ONLY, manageNumber, account.connectAccount)
  router.delete('/account', NUMBER_HUMAN_ONLY, manageNumber, account.disconnectAccount)
  router.post('/account/app-opened', account.markAppOpened)
  if (sales) router.patch('/account/click-to-chat', manageNumber, account.updateClickToChat)

  // Leer y responder: cualquiera que pasó las llaves del router (en un proyecto,
  // también alguien que no es del equipo, para cubrir a un compañero).
  router.get('/conversations',                 conversations.listConversations)
  router.get('/conversations/:id/messages',    conversations.getMessages)
  router.post('/conversations/:id/messages',   conversations.sendMessage)
  router.post('/conversations/:id/media',      uploadFile, conversations.sendMedia)
  router.post('/conversations/:id/messages/:messageId/reaction', conversations.reactToMessage)
  router.post('/conversations/:id/read',       conversations.markRead)
  router.post('/conversations/:id/unread',     conversations.markUnread)
  router.patch('/conversations/:id/assign',    conversations.assignConversation)
  router.patch('/conversations/:id/bot',       conversations.toggleConversationBot)
  router.patch('/conversations/:id/pin',       conversations.togglePin)
  router.patch('/conversations/:id/block',     conversations.toggleBlock)
  router.post('/conversations/:id/reopen',     templates.reopenConversation)
  if (sales) {
    router.patch('/conversations/:id/contact',     conversations.linkContact)
    router.post('/conversations/:id/contact',      conversations.createContactFromConversation)
    router.patch('/conversations/:id/attribution', conversations.updateAttribution)
  }

  // Bot: la config es por ámbito y tiene costo real (tokens de IA por mensaje).
  // En Ventas la configura el equipo comercial; en un proyecto, su equipo o un
  // admin (`configure`). Leerla (y su consumo) es libre.
  router.get('/bot',  bot.getBotConfig)
  router.put('/bot',  configure, bot.saveBotConfig)
  router.post('/bot/test', configure, bot.testBotConfig)
  router.get('/bot/models', bot.getBotModels)
  router.get('/bot/usage',  bot.getBotUsage)
  router.get('/bot/documents',        bot.listBotDocuments)
  router.post('/bot/documents',       configure, uploadFile, bot.uploadBotDocument)
  router.post('/bot/documents/direct', configure, bot.uploadBotDocumentDirect) // JSON (agentes): base64 hasta ~700 KB por el body de 1 MB; más grande, por url
  router.delete('/bot/documents/:id', configure, bot.deleteBotDocument)
  router.get('/bot/escalations', bot.listBotEscalations)

  // Plantillas del número activo del ámbito. Sincronizar y crear tienen costo y
  // aprobación de Meta detrás: mismo criterio que configurar el bot.
  router.get('/templates',        templates.listTemplates)
  router.post('/templates',       configure, templates.createTemplate)
  router.post('/templates/sync',  configure, templates.syncTemplates)
  router.delete('/templates/:id', configure, templates.deleteTemplate)

  // Reglas de reactivación: solo Ventas (reabren leads vencidos).
  if (sales) {
    router.get('/automation-rules',              automation.listRules)
    router.post('/automation-rules',             automation.createRule)
    router.patch('/automation-rules/:id',        automation.updateRule)
    router.delete('/automation-rules/:id',       automation.deleteRule)
    router.post('/automation-rules/:id/run-now', automation.runRuleNow)
  }

  return router
}

module.exports = { buildScopedWhatsappRouter }
