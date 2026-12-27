const router = require('express').Router()
const { list, markAllRead, markRead, markUnread } = require('../controllers/notifications.controller')
const { auth } = require('../middleware/auth')
const { resolveWorkspace } = require('../middleware/workspace')

router.use(auth)
router.use(resolveWorkspace)

router.get('/',          list)
router.post('/read-all', markAllRead)
router.post('/read',     markRead)
router.post('/unread',   markUnread)

module.exports = router
