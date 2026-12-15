const router = require('express').Router()
const {
  listMine, createMine, revokeMine, destroyMine, updateMine, duplicateMine, bulkRevokeMine, bulkMoveMine,
  getWakeConfig, saveWakeConfig,
} = require('../controllers/mcpTokens.controller')
const { auth } = require('../middleware/auth')
const { resolveWorkspace, workspaceAdminOnly } = require('../middleware/workspace')
const { guideForPeople } = require('../mcp/guide')
const { tools: mcpTools } = require('../mcp/toolCatalog')

router.use(auth)
router.use(resolveWorkspace)

// La guía que reciben los agentes (instrucciones del handshake + bliss_guide), para
// que la persona vea qué se les dice. Es la misma para todos los workspaces y no
// tiene datos de nadie: cualquier miembro la puede leer.
router.get('/guide', (req, res) => res.json(guideForPeople(mcpTools)))

// Antes de /:id, que si no se come "wake-config" como id.
router.get('/wake-config',  getWakeConfig)
router.put('/wake-config',  workspaceAdminOnly, saveWakeConfig)

router.get('/',             listMine)
router.post('/',            createMine)
// Limpieza: varios agentes propios a la vez (antes de /:id por las dudas).
router.post('/bulk-revoke', bulkRevokeMine)
router.post('/bulk-move',   bulkMoveMine)
router.post('/:id/duplicate', duplicateMine)
router.patch('/:id/revoke', revokeMine)
router.patch('/:id',        updateMine)
router.delete('/:id',       destroyMine) // solo un agente ya revocado

module.exports = router
