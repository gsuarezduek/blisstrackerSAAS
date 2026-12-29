const router = require('express').Router()
const multer = require('multer')
const projects = require('../controllers/projects/projects.controller')
const projectTasks = require('../controllers/projects/projectTasks.controller')
const projectSettings = require('../controllers/projects/projectSettings.controller')
const projectSituation = require('../controllers/projects/projectSituation.controller')
const checklistTemplates = require('../controllers/projects/checklistTemplates.controller')
const globalSettings = require('../controllers/projects/globalSettings.controller')
const projectAccess = require('../controllers/projects/projectAccess.controller')
const projectFiles = require('../controllers/projects/projectFiles.controller')
const briefs = require('../controllers/briefs.controller')
const meetings = require('../controllers/projectMeetings.controller')
const projectReports = require('../controllers/projectReports.controller')
const clientPortal = require('../controllers/clientPortal.controller')
const { auth } = require('../middleware/auth')
const { resolveWorkspace, workspaceAdminOnly } = require('../middleware/workspace')
const { requireProjectAccess } = require('../middleware/projectPrivacy')

const uploadPortalBanner = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } })

// Miniatura de un archivo de la Nube (primer frame de un video / imagen
// reducida, generada en el browser). El tope real lo valida el controller
// (MAX_THUMB_BYTES); acá el de multer es apenas más generoso para que el error
// legible salga del controller — mismo criterio que contenido.routes.js.
const uploadThumbnail = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024 } })

// Audio del resumen automático de reuniones: el tope real lo pone la API de
// transcripción (25 MB por request) — ver AUDIO_MAX_BYTES en projectMeetings.controller.js.
// Multer corta un poco antes para no gastar banda con algo que la API va a rechazar.
const MEETING_AUDIO_MAX_MB = 24
const uploadMeetingAudio = multer({ storage: multer.memoryStorage(), limits: { fileSize: MEETING_AUDIO_MAX_MB * 1024 * 1024 } })

// Mismo patrón que chat.routes.js: traduce el error de multer a una respuesta legible
// en vez de dejarlo caer al handler global (que lo devolvería como 500).
function uploadAudio(req, res, next) {
  uploadMeetingAudio.single('audio')(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: `El audio supera el máximo de ${MEETING_AUDIO_MAX_MB} MB (tope del servicio de transcripción). Probá grabar menos tiempo.` })
      }
      return res.status(400).json({ error: `No se pudo subir el audio: ${err.message}` })
    }
    if (err) return next(err)
    next()
  })
}

router.use(auth)
router.use(resolveWorkspace)

// Gate único para TODA ruta de este router que use `:id`: si el proyecto es privado,
// solo el equipo (ProjectMember) o admin/owner pasan — el resto del workspace recibe
// 403 antes de llegar al controller. Para un proyecto NO privado no cambia nada (sigue
// "equipo = etiqueta, no barrera" como siempre). Esto cubre de una sola vez /members,
// /tasks, /completed, /star, /links, /situation, /info, /accesos*, /briefs*,
// /reports/hours-history, /client-portal*, /meetings*, /files* y la propia /privacy —
// sin tocar cada controller individualmente. Mismo middleware que usa contenido.routes.js.
// Ver concepto "Proyectos privados" en CLAUDE.md.
router.param('id', requireProjectAccess)

router.get('/',                            projects.list)
router.get('/all',                         workspaceAdminOnly, projects.listAll)
router.get('/settings',                    workspaceAdminOnly, globalSettings.getGlobalSettings)
router.patch('/settings',                  workspaceAdminOnly, globalSettings.saveGlobalSettings)
router.post('/settings/late-notification/test', workspaceAdminOnly, globalSettings.testLateNotification)
router.post('/settings/marketing-digest/test', workspaceAdminOnly, globalSettings.testMarketingDigest)
router.get('/settings/ai-usage',           workspaceAdminOnly, globalSettings.getAiUsage)
router.get('/settings/storage-usage',      workspaceAdminOnly, globalSettings.getStorageUsage)
router.get('/:id/members',                 projects.getMembers)
router.get('/:id/tasks',                   projectTasks.projectTasks)
router.get('/:id/completed',               projectTasks.projectCompletedHistory)
router.post('/',                           workspaceAdminOnly, projects.create)
router.put('/:id',                         workspaceAdminOnly, projects.update)
// Equipo del proyecto: admin/owner o cualquiera que ya sea del equipo (el gate está
// en el controller). El resto de la ficha sigue siendo del PUT /:id, solo de admin.
router.put('/:id/team',                    projects.updateTeam)
router.delete('/:id',                      workspaceAdminOnly, projects.remove)
router.patch('/:id/star',                  projects.toggleStar)
router.patch('/:id/privacy',               projects.setPrivacy)
router.put('/:id/links',                   projectSettings.saveLinks)
router.get('/:id/accesos',                 projectAccess.listAccesses)
router.post('/:id/accesos',                projectAccess.addAccess)
// Antes de '/:accessId' para que 'logs' no se lea como un id de acceso.
router.get('/:id/accesos/logs',            projectAccess.listLogs)
router.get('/:id/accesos/:accessId/reveal', projectAccess.revealAccess)
router.patch('/:id/accesos/:accessId',     projectAccess.updateAccess)
router.delete('/:id/accesos/:accessId',    projectAccess.deleteAccess)
router.get('/:id/situation',               projectSituation.listEntries)
router.post('/:id/situation',              projectSituation.createEntry)
router.patch('/:id/situation/:entryId',    projectSituation.updateEntry)
router.delete('/:id/situation/:entryId',   projectSituation.deleteEntry)
router.get('/:id/checklist-templates',                  checklistTemplates.listTemplates)
router.post('/:id/checklist-templates',                 checklistTemplates.createTemplate)
router.patch('/:id/checklist-templates/:templateId',    checklistTemplates.updateTemplate)
router.delete('/:id/checklist-templates/:templateId',   checklistTemplates.deleteTemplate)
router.patch('/:id/info',                  projectSettings.saveInfo)
// Marketing/Contenido prendidos o apagados para ESTE proyecto (ver concepto
// "Secciones por proyecto (Marketing, Contenido, Briefs)"). Va acá y no en los routers de cada
// módulo: con el módulo apagado, sus rutas ya devuelven 404 para este proyecto,
// así que no habría por dónde volver a prenderlo.
router.patch('/:id/modules',               projectSettings.saveModules)
router.get('/:id/briefs',                  briefs.listBriefs)
router.put('/:id/briefs/:type',            briefs.saveBrief)
router.delete('/:id/briefs/:type',         briefs.deleteBrief)
router.get('/:id/reports/hours-history',   projectReports.hoursHistory)

// Portal de cliente (acceso externo, solo lectura, ver clientPortal.controller.js)
router.get('/:id/client-portal',           clientPortal.getClientPortal)
router.put('/:id/client-portal',           clientPortal.saveClientPortal)
router.patch('/:id/client-portal',         clientPortal.updateClientPortal)
router.delete('/:id/client-portal',        clientPortal.deleteClientPortal)
router.post('/:id/client-portal/banner',   uploadPortalBanner.single('image'), clientPortal.uploadPortalBanner)
router.delete('/:id/client-portal/banner', clientPortal.deletePortalBanner)

// Contactos autorizados del portal (multi-contacto) — ABM independiente del PUT de arriba
router.get('/:id/client-portal/contacts',           clientPortal.listContacts)
router.post('/:id/client-portal/contacts',          clientPortal.createContact)
router.patch('/:id/client-portal/contacts/:cid',    clientPortal.updateContact)
router.delete('/:id/client-portal/contacts/:cid',   clientPortal.deleteContact)

// Reuniones del proyecto (formato L10 sin puntaje; con cronómetro y to-dos al dashboard)
router.get('/:id/meetings',                                 meetings.listMeetings)
router.get('/:id/meetings/transcription-status',            meetings.getTranscriptionAvailability)
router.post('/:id/meetings',                                meetings.createMeeting)
router.patch('/:id/meetings/:mid',                          meetings.updateMeeting)
router.delete('/:id/meetings/:mid',                         meetings.deleteMeeting)
router.post('/:id/meetings/:mid/start',                     meetings.startMeeting)
router.post('/:id/meetings/:mid/finish',                    meetings.finishMeeting)
router.post('/:id/meetings/:mid/participants',              meetings.addParticipant)
router.delete('/:id/meetings/:mid/participants/:uid',       meetings.removeParticipant)
router.post('/:id/meetings/:mid/todos',                     meetings.createTodo)
router.patch('/:id/meetings/:mid/todos/:tid',               meetings.updateTodo)
router.delete('/:id/meetings/:mid/todos/:tid',              meetings.deleteTodo)
router.post('/:id/meetings/:mid/transcribe-test',           uploadAudio, meetings.transcribeMeetingTest)

// Archivos del proyecto (repositorio tipo Drive sobre R2 — ver projectFiles.controller.js)
router.get('/:id/files',                    projectFiles.listFiles)
router.get('/:id/files/search',             projectFiles.searchFiles)
router.get('/:id/files/trash',              projectFiles.listTrash)
router.post('/:id/files/folders',           projectFiles.createFolder)
router.post('/:id/files/presign',           projectFiles.presignFile)
router.post('/:id/files/direct',            projectFiles.directUpload)
router.post('/:id/files/:fileId/confirm',   projectFiles.confirmFile)
router.delete('/:id/files/:fileId/pending', projectFiles.abortUpload)
router.get('/:id/files/:fileId/signed-url', projectFiles.fileSignedUrl)
router.post('/:id/files/:fileId/thumbnail', uploadThumbnail.single('thumbnail'), projectFiles.uploadThumbnail)
router.get('/:id/files/:fileId/download',   projectFiles.downloadFile)
router.get('/:id/files/:fileId/content',    projectFiles.readFileContent)
router.post('/:id/files/download-zip',      projectFiles.downloadZip)
router.get('/:id/files/:fileId/locate',     projectFiles.locateFile)
router.post('/:id/files/:itemId/public-link',   projectFiles.createPublicLink)
router.delete('/:id/files/:itemId/public-link', projectFiles.revokePublicLink)
router.post('/:id/files/:itemId/restore',   projectFiles.restoreItem)
router.delete('/:id/files/:itemId/purge',   workspaceAdminOnly, projectFiles.purgeItem)
router.patch('/:id/files/:itemId',          projectFiles.updateItem)
router.delete('/:id/files/:itemId',         projectFiles.deleteItem)

module.exports = router
