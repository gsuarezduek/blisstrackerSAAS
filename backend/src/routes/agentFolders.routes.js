const router = require('express').Router()
const c = require('../controllers/agentFolders.controller')
const { auth } = require('../middleware/auth')
const { resolveWorkspace } = require('../middleware/workspace')

// Carpetas de agentes de Preferencias → Agentes IA: personales, cada uno las suyas.
router.use(auth)
router.use(resolveWorkspace)

router.get('/',             c.listFolders)
router.post('/',            c.createFolder)
router.patch('/:id',        c.patchFolder)
router.delete('/:id',       c.removeFolder)
router.post('/:id/agents',  c.moveAgentsToFolder)

module.exports = router
