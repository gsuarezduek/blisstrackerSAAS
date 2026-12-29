const router = require('express').Router()
const multer = require('multer')
const { auth } = require('../middleware/auth')
const { resolveWorkspace, salesGuard, workspaceAdminOnly } = require('../middleware/workspace')
const { requireFeatureFlag } = require('../lib/featureFlags')

const dashboard   = require('../controllers/ventas/salesDashboard.controller')
const companies   = require('../controllers/ventas/companies.controller')
const contacts    = require('../controllers/ventas/contacts.controller')
const leads       = require('../controllers/ventas/leads.controller')
const research    = require('../controllers/ventas/leadResearch.controller')
const proposals   = require('../controllers/ventas/proposals.controller')
const proposalPdf = require('../controllers/ventas/proposalPdf.controller')
const metrics     = require('../controllers/ventas/salesMetrics.controller')
const leadWebhook = require('../controllers/ventas/leadWebhook.controller')
const origins     = require('../controllers/ventas/origins.controller')
const followup    = require('../controllers/ventas/proposalFollowup.controller')

// PDF final de una propuesta. `defParamCharset`: sin esto multer lee el nombre del archivo en
// latin1 y "Propuesta diseño.pdf" le llega roto al cliente.
const PDF_MAX_MB = 30
const pdfUpload = multer({
  storage: multer.memoryStorage(), limits: { fileSize: PDF_MAX_MB * 1024 * 1024, files: 1 }, defParamCharset: 'utf8',
})
function uploadPdfFile(req, res, next) {
  pdfUpload.single('file')(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      return err.code === 'LIMIT_FILE_SIZE'
        ? res.status(413).json({ error: `El PDF supera el máximo de ${PDF_MAX_MB} MB.` })
        : res.status(400).json({ error: `No se pudo subir el archivo: ${err.message}` })
    }
    next(err)
  })
}

// Todo el módulo Ventas requiere: autenticación + workspace + pertenecer al equipo
// comercial (o ser admin/owner) + que el feature flag `ventas` esté habilitado
// para el workspace (validado dentro de salesGuard).
router.use(auth)
router.use(resolveWorkspace)
router.use(salesGuard)

// Dashboard + métricas + equipo comercial
router.get('/dashboard', dashboard.getDashboard)
router.get('/metrics',   metrics.getMetrics)
router.get('/team',      dashboard.getTeam)

// Intake público de Leads (formulario web) — gestión del token, admin-only.
router.get('/lead-webhook',             workspaceAdminOnly, leadWebhook.getStatus)
router.post('/lead-webhook/regenerate', workspaceAdminOnly, leadWebhook.regenerate)
router.delete('/lead-webhook',          workspaceAdminOnly, leadWebhook.revoke)

// Orígenes de lead (catálogo base + los propios del workspace). Editar, admin-only.
router.get('/origins',          origins.listOrigins)
router.post('/origins',         workspaceAdminOnly, origins.createOrigin)
router.patch('/origins/:key',   workspaceAdminOnly, origins.renameOrigin)
router.delete('/origins/:key',  workspaceAdminOnly, origins.deleteOrigin)

// Seguimiento de propuestas sin respuesta. Configurar, admin-only.
router.get('/proposal-followup', followup.getConfig)
router.put('/proposal-followup', workspaceAdminOnly, followup.saveConfig)

// Empresas
router.get('/companies',        companies.listCompanies)
router.post('/companies',       companies.createCompany)
router.get('/companies/:id',    companies.getCompany)
router.patch('/companies/:id',  companies.updateCompany)
router.delete('/companies/:id', companies.deleteCompany)

// Contactos
router.get('/contacts',         contacts.listContacts)
router.post('/contacts',        contacts.createContact)
router.patch('/contacts/:id',   contacts.updateContact)
router.delete('/contacts/:id',  contacts.deleteContact)

// Leads / Oportunidades
router.get('/leads',                    leads.listLeads)
router.post('/leads',                   leads.createLead)
router.get('/leads/:id',                leads.getLead)
router.patch('/leads/:id',              leads.updateLead)
router.delete('/leads/:id',             leads.deleteLead)
router.patch('/leads/:id/status',       leads.changeStatus)
router.patch('/leads/:id/owner',        leads.changeOwner)
router.patch('/leads/:id/archive',      leads.archiveLead)
router.patch('/leads/:id/followup',     followup.setReplied)
router.post('/leads/:id/followup/extend', followup.extend)
router.post('/leads/:id/actions',                leads.addAction)
router.patch('/leads/:id/actions/:actionId/resolve', leads.resolveAction)
router.delete('/leads/:id/actions/:actionId',     leads.deleteAction)
router.post('/leads/:id/notes',         leads.addNote)
router.delete('/leads/:id/notes/:noteId', leads.deleteNote)
router.post('/leads/:id/convert',       leads.convertToProject)

// WhatsApp embebido (Fase 2 del plan de WhatsApp) — requiere además el
// feature flag propio `whatsapp` (independiente de `ventas`, ver whatsapp.routes.js).
router.get('/leads/:id/whatsapp', requireFeatureFlag('whatsapp'), leads.getLeadWhatsapp)

// IA (Fase 2): investigación de la empresa + generador de propuestas
router.post('/leads/:id/research',      research.startResearch)
router.get('/leads/:id/research',       research.getLatestResearch)
router.post('/leads/:id/research/:researchId/report',  research.generateReport)
router.patch('/leads/:id/research/:researchId/report', research.updateReport)
router.get('/leads/:id/proposals',      proposals.listProposals)
router.post('/leads/:id/proposals/brief', proposals.createBrief)
router.post('/leads/:id/proposals',     proposals.createProposal)
router.patch('/leads/:id/proposals/:pid',  proposals.updateProposal)
router.delete('/leads/:id/proposals/:pid', proposals.deleteProposal)
// PDF final hecho por fuera (reemplaza a la propuesta en el link público)
router.post('/leads/:id/proposals/pdf',        uploadPdfFile, proposalPdf.createFromPdf)
router.put('/leads/:id/proposals/:pid/pdf',    uploadPdfFile, proposalPdf.uploadPdf)
router.get('/leads/:id/proposals/:pid/pdf',    proposalPdf.getPdfUrl)
router.delete('/leads/:id/proposals/:pid/pdf', proposalPdf.removePdf)

module.exports = router
