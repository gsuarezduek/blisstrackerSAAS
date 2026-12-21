const router = require('express').Router()
const { login, verifyMfa, me, forgotPassword, resetPassword, verifyEmailChange, verifyEmail, resendVerificationEmail, connectGoogleWithToken, googleLogin, createAuthHandoff, exchangeAuthHandoff, switchWorkspace, refreshSession, recordLogin, logout } = require('../controllers/auth.controller')
const { auth } = require('../middleware/auth')
const { resolveWorkspace } = require('../middleware/workspace')
const prisma = require('../lib/prisma')
const { normalizeEmail } = require('../lib/normalizeEmail')

router.post('/login',             login)
router.post('/handoff',           createAuthHandoff)
router.post('/handoff/exchange',  exchangeAuthHandoff)
router.post('/mfa/verify',        verifyMfa)   // paso 2 del login con 2FA (público: todavía no hay sesión)
router.post('/google',            googleLogin)
router.post('/forgot-password',   forgotPassword)
router.post('/reset-password',    resetPassword)
router.post('/verify-email-change', verifyEmailChange)
router.post('/verify-email',        verifyEmail)
router.post('/resend-verification', auth, resendVerificationEmail)
router.post('/connect-google',      connectGoogleWithToken)
router.post('/switch-workspace',  auth, switchWorkspace)
// Renovación silenciosa de la sesión (tope de 30 días desde el ingreso, lib/sessionToken.js).
router.post('/refresh',           auth, refreshSession)

// Verificar si un email ya tiene cuenta (público, para el formulario de registro)
router.get('/check-email', async (req, res) => {
  const { email } = req.query
  if (!email) return res.status(400).json({ error: 'Email requerido' })
  const user = await prisma.user.findFirst({ where: { email: { equals: normalizeEmail(email), mode: 'insensitive' } }, select: { id: true } })
  res.json({ exists: !!user })
})

// /me y /logout necesitan contexto de workspace para devolver datos del miembro
router.get('/me',             auth, resolveWorkspace, me)
router.post('/record-login',  auth, resolveWorkspace, recordLogin)
router.post('/logout',        auth, logout)

module.exports = router
