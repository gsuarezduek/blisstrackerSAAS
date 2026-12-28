const express = require('express')
const router = express.Router()
const { getPublicProposal } = require('../controllers/ventas/proposals.controller')
const { getPublicPdfUrl } = require('../controllers/ventas/proposalPdf.controller')

// Sin auth — link público de solo lectura para compartir una propuesta con
// el cliente (mismo criterio que /api/public/report/:token).
router.get('/proposal/:token', getPublicProposal)
router.get('/proposal/:token/pdf', getPublicPdfUrl)

module.exports = router
