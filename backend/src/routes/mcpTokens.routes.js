const router = require('express').Router()
const {
  listMine, createMine, revokeMine, destroyMine, updateMine, duplicateMine, bulkRevokeMine, bulkMoveMine,
  getWakeConfig, saveWakeConfig,
} = require('../controllers/mcpTokens.controller')
const { auth } = require('../middleware/auth')
const { resolveWorkspace, workspaceAdminOnly } = require('../middleware/workspace')

router.use(auth)
router.use(resolveWorkspace)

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
