const router = require('express').Router()
const { redirectToWhatsapp, snippet } = require('../controllers/whatsapp/clickToChatPublic.controller')

// Sin auth — link de seguimiento de WhatsApp (atribución del origen de cada
// conversación). La identidad del workspace la da el slug en la URL.
router.get('/wa/:slug/snippet.js', snippet)
router.get('/wa/:slug', redirectToWhatsapp)

module.exports = router
