require('dotenv').config()
require('./lib/httpDefaults') // timeout global de axios: antes que cualquier servicio
const dns = require('dns')
dns.setDefaultResultOrder('ipv4first')
const express = require('express')
const cors = require('cors')
const helmet = require('helmet')
const rateLimit = require('express-rate-limit')
const { ipKeyGenerator } = rateLimit
const jwt = require('jsonwebtoken')

const userOrIpKey = (req) => {
  const auth = req.headers.authorization || ''
  if (auth.startsWith('Bearer ')) {
    try {
      const payload = jwt.verify(auth.slice(7), process.env.JWT_SECRET)
      if (payload?.userId) return `u:${payload.userId}`
    } catch {}
  }
  return `ip:${ipKeyGenerator(req.ip)}`
}

const authRoutes              = require('./routes/auth.routes')
const workspaceRoutes         = require('./routes/workspace.routes')
const usersRoutes             = require('./routes/users.routes')
const projectsRoutes          = require('./routes/projects.routes')
const tasksRoutes             = require('./routes/tasks.routes')
const workdaysRoutes          = require('./routes/workdays.routes')
const reportsRoutes           = require('./routes/reports.routes')
const realtimeRoutes          = require('./routes/realtime.routes')
const servicesRoutes          = require('./routes/services.routes')
const feedbackRoutes          = require('./routes/feedback.routes')
const notificationsRoutes     = require('./routes/notifications.routes')
const navRoutes               = require('./routes/nav.routes')
const devicesRoutes           = require('./routes/devices.routes')
const rolesRoutes             = require('./routes/roles.routes')
const profileRoutes           = require('./routes/profile.routes')
const notesRoutes             = require('./routes/notes.routes')
const insightsRoutes          = require('./routes/insights.routes')
const roleExpectationsRoutes  = require('./routes/roleExpectations.routes')
const adminProductivityRoutes = require('./routes/adminProductivity.routes')
const rrhhRoutes              = require('./routes/rrhh.routes')
const legajoRoutes            = require('./routes/legajo.routes')
const vacationRoutes          = require('./routes/vacation.routes')
const benefitsRoutes          = require('./routes/benefits.routes')
const announcementsRoutes     = require('./routes/announcements.routes')
const avatarsRoutes           = require('./routes/avatars.routes')
const socialImageRoutes       = require('./routes/socialImage.routes')
const featureFlagsRoutes      = require('./routes/featureFlags.routes')
const marketingRoutes         = require('./routes/marketing.routes')
const billingRoutes           = require('./routes/billing.routes')
const superadminRoutes        = require('./routes/superadmin.routes')
const legalRoutes             = require('./routes/legal.routes')
const landingRoutes           = require('./routes/landing.routes')
const publicReportRoutes      = require('./routes/publicReport.routes')
const publicFinanzasRoutes    = require('./routes/publicFinanzas.routes')
const publicBlogRoutes        = require('./routes/publicBlog.routes')
const publicProposalRoutes    = require('./routes/publicProposal.routes')
const publicLeadsRoutes       = require('./routes/publicLeads.routes')
const publicClientPortalRoutes = require('./routes/publicClientPortal.routes')
const publicFilesRoutes        = require('./routes/publicFiles.routes')
const publicPricingRoutes      = require('./routes/publicPricing.routes')
const publicMailingRoutes      = require('./routes/publicMailing.routes')
const { handleResendMailingWebhook } = require('./webhooks/mailingResend.webhook')
const { handleSesMailingWebhook } = require('./webhooks/mailingSes.webhook')
const eosRoutes               = require('./routes/eos.routes')
const processesRoutes         = require('./routes/processes.routes')
const gamificationRoutes      = require('./routes/gamification.routes')
const ventasRoutes            = require('./routes/ventas.routes')
const contenidoRoutes         = require('./routes/contenido.routes')
const calendarRoutes          = require('./routes/calendar.routes')
const finanzasRoutes          = require('./routes/finanzas.routes')
const chatRoutes              = require('./routes/chat.routes')
const searchRoutes            = require('./routes/search.routes')
const whatsappRoutes          = require('./routes/whatsapp.routes')
const projectWhatsappRoutes = require('./routes/projectWhatsapp.routes')
const whatsappMediaPublicRoutes = require('./routes/whatsappMediaPublic.routes')
const whatsappClickPublicRoutes = require('./routes/whatsappClickPublic.routes')
const chatAttachmentPublicRoutes = require('./routes/chatAttachmentPublic.routes')
const mcpRoutes                = require('./routes/mcp.routes')
const mcpTokensRoutes          = require('./routes/mcpTokens.routes')
const agentFoldersRoutes       = require('./routes/agentFolders.routes')
const agentsRoutes             = require('./routes/agents.routes')
const { handleWebhook }       = require('./webhooks/stripe.webhook')
const { handleChakraWebhook } = require('./webhooks/whatsapp.webhook')

const app = express()

app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' }, // permite cargar imágenes cross-origin (avatares)
}))

// CORS: acepta cualquier subdominio de blisstracker.app + localhost en dev.
// Mismo chequeo lo reutiliza Socket.IO (lib/socket.js) vía lib/corsOrigins.js.
const { isAllowedOrigin } = require('./lib/corsOrigins')

const appCors = cors({
  origin: (origin, callback) => {
    if (isAllowedOrigin(origin)) return callback(null, true)
    // 403 y no 500: es un rechazo nuestro, no una falla. El origen va en el error
    // para que el log diga QUIÉN fue (antes solo quedaba el stack, sin el origen).
    callback(Object.assign(new Error('Not allowed by CORS'), { status: 403, isOperational: true, origin }))
  },
  credentials: true,
})
// El formulario de suscripción de Mailing se pega en la web de cada CLIENTE, así
// que tiene que aceptar cualquier origen. Sin credenciales (no viaja ninguna
// cookie ni token) y solo para ese path: el resto de la API sigue cerrado.
const subscribeCors = cors({ origin: true, credentials: false, methods: ['POST', 'OPTIONS'] })
app.use((req, res, next) => (
  req.path.startsWith('/api/public/mailing/subscribe/') ? subscribeCors(req, res, next) : appCors(req, res, next)
))

// El webhook de Stripe necesita el body RAW — debe montarse ANTES de express.json()
app.post('/api/billing/webhook', express.raw({ type: 'application/json' }), handleWebhook)

// Mismo motivo: el webhook de Chakra firma el body crudo (X-Chakra-Signature-256).
app.post('/api/whatsapp/webhook/chakra', express.raw({ type: 'application/json' }), handleChakraWebhook)

// Mismo motivo: Resend firma con Svix sobre el body crudo. Un webhook por proyecto
// (el token de la URL lo identifica), creado en la cuenta de Resend del cliente.
app.post('/api/mailing/webhook/resend/:token', express.raw({ type: 'application/json' }), handleResendMailingWebhook)
// SNS manda `text/plain` aunque el cuerpo sea JSON, y la firma es sobre esos campos.
app.post('/api/mailing/webhook/ses/:token', express.raw({ type: () => true, limit: '256kb' }), handleSesMailingWebhook)

// 1mb: los editores WYSIWYG (informes, briefs, notas) y payloads de regeneración
// superan holgadamente 100kb. Multipart (uploads de imagen) va por multer, no por acá.
app.use(express.json({ limit: '1mb' }))
app.set('trust proxy', 1)

const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  keyGenerator: userOrIpKey,
  message: { error: 'Demasiadas solicitudes. Intentá de nuevo en 15 minutos.' },
  standardHeaders: true,
  legacyHeaders: false,
  // El pixel y los clics de Mailing los piden los proxies de imágenes de Gmail/
  // Outlook desde pocas IPs compartidas: con el límite por IP, una campaña abierta
  // por miles de personas cortaría el tracking (y los clics darían 429 al lector).
  skip: (req) => req.path === '/api/health' || /^\/api\/public\/mailing\/(o|c)\//.test(req.originalUrl),
})
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: { error: 'Demasiados intentos. Intentá de nuevo en 15 minutos.' },
  standardHeaders: true,
  legacyHeaders: false,
})
// Instancia PROPIA (no reusar loginLimiter): express-rate-limit comparte el
// contador entre todos los paths montados sobre la misma instancia, y un login
// con 2FA gasta 1 intento de /login + hasta 5 de /mfa/verify. Con un presupuesto
// compartido de 15, dos logins con el código mal tipeado dejaban a la persona
// afuera 15 minutos. El tope por intento ya lo pone el desafío (5 por mfaToken,
// lib/mfaChallenge.js); esto sólo corta el otro ángulo: muchos desafíos nuevos
// desde una misma IP.
// Registro de workspace (POST /api/workspaces): mismo tope que el login y con
// instancia propia por la misma razón que mfaVerifyLimiter. Antes solo tenía el
// global (1000 cada 15 min) y, cuando aceptaba la contraseña de una cuenta
// existente, servía para probar contraseñas sin el límite del login.
const registerLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: { error: 'Demasiados intentos. Intentá de nuevo en 15 minutos.' },
  standardHeaders: true,
  legacyHeaders: false,
})
const mfaVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { error: 'Demasiados intentos. Intentá de nuevo en 15 minutos.' },
  standardHeaders: true,
  legacyHeaders: false,
})
// También con instancia propia: con 2FA activo este endpoint verifica un código
// de 6 dígitos, y el enlace de reset vive 1 hora.
const resetPasswordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: { error: 'Demasiados intentos. Intentá de nuevo en 15 minutos.' },
  standardHeaders: true,
  legacyHeaders: false,
})
const forgotPasswordLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: { error: 'Demasiadas solicitudes. Intentá de nuevo en 1 hora.' },
  standardHeaders: true,
  legacyHeaders: false,
})
const aiLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  message: { error: 'Límite de solicitudes AI alcanzado. Intentá de nuevo en 1 hora.' },
  standardHeaders: true,
  legacyHeaders: false,
})
const contactLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: { error: 'Demasiados mensajes. Intentá de nuevo en 1 hora.' },
  standardHeaders: true,
  legacyHeaders: false,
})
// Keyeado por token (no por IP): el abuso contra un workspace no debe afectar a
// otros, y no penaliza tráfico legítimo multi-IP de un mismo formulario.
const leadWebhookLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  keyGenerator: (req) => req.params.token || ipKeyGenerator(req.ip),
  message: { error: 'Demasiados envíos. Intentá de nuevo más tarde.' },
  standardHeaders: true,
  legacyHeaders: false,
})
app.use('/api', globalLimiter)
app.use('/api/auth/login', loginLimiter)
app.use('/api/auth/google', loginLimiter)
app.use('/api/auth/mfa/verify', mfaVerifyLimiter)
app.use('/api/auth/reset-password', resetPasswordLimiter)
app.use('/api/auth/forgot-password', forgotPasswordLimiter)
// Instancia propia: el código de cruce de dominio dura 60s y es de un solo uso.
// No comparte contador con /login, que ya gastó el suyo al emitir la sesión.
const handoffLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { error: 'Demasiados intentos. Intentá de nuevo en 15 minutos.' },
  standardHeaders: true,
  legacyHeaders: false,
})
app.use('/api/auth/handoff', handoffLimiter)
// Misma instancia propia que el reset: /join ahora verifica contraseña y, con
// 2FA, un código de 6 dígitos. El token de la invitación es secreto, pero quien
// lo tiene no puede probar contraseñas sin tope.
const joinLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: { error: 'Demasiados intentos. Intentá de nuevo en 15 minutos.' },
  standardHeaders: true,
  legacyHeaders: false,
})
app.use('/api/workspaces/join', joinLimiter)
// app.post y no app.use: app.use('/api/workspaces') limitaría todas las rutas del workspace.
app.post('/api/workspaces', registerLimiter)
app.use('/api/insights/refresh', aiLimiter)
app.use('/api/marketing/geo/audit', aiLimiter)
app.use('/api/landing/contact', contactLimiter)
app.use('/api/public/leads/:token', leadWebhookLimiter)

// Link de seguimiento de WhatsApp: cada visita guarda un clic. Por IP — una
// persona real hace un par de clics, no decenas por minuto.
const whatsappClickLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  message: 'Demasiados clics. Intentá de nuevo en un minuto.',
  // El snippet.js se pide en cada página del sitio del cliente (con caché de 1 h): no es un clic.
  skip: (req) => req.path.endsWith('/snippet.js'),
  standardHeaders: true,
  legacyHeaders: false,
})
app.use('/api/public/wa/:slug', whatsappClickLimiter)
// Formulario de suscripción de Mailing: instancia propia, keyeada por formulario +
// IP. Cada envío puede disparar un mail de confirmación, así que el tope es bajo.
const mailingSubscribeLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  keyGenerator: (req) => `${req.params.formToken || ''}:${ipKeyGenerator(req.ip)}`,
  message: { error: 'Demasiados intentos. Probá más tarde.' },
  standardHeaders: true,
  legacyHeaders: false,
})
app.use('/api/public/mailing/subscribe/:formToken', mailingSubscribeLimiter)

app.use('/api/auth',              authRoutes)
app.use('/api/workspaces',        workspaceRoutes)
app.use('/api/users',             usersRoutes)
app.use('/api/projects',          projectsRoutes)
app.use('/api/tasks',             tasksRoutes)
app.use('/api/workdays',          workdaysRoutes)
app.use('/api/reports',           reportsRoutes)
app.use('/api/realtime',          realtimeRoutes)
app.use('/api/services',          servicesRoutes)
app.use('/api/feedback',          feedbackRoutes)
app.use('/api/notifications',     notificationsRoutes)
app.use('/api/nav',               navRoutes)
app.use('/api/devices',           devicesRoutes)
app.use('/api/roles',             rolesRoutes)
app.use('/api/profile',           profileRoutes)
app.use('/api/notes',             notesRoutes)
app.use('/api/insights',          insightsRoutes)
app.use('/api/role-expectations', roleExpectationsRoutes)
app.use('/api/admin/productivity', adminProductivityRoutes)
app.use('/api/admin/rrhh',        rrhhRoutes)
app.use('/api/legajo',            legajoRoutes)
app.use('/api/vacation',          vacationRoutes)
app.use('/api/benefits',          benefitsRoutes)
app.use('/api/announcements',     announcementsRoutes)
app.use('/api/avatars',           avatarsRoutes)
app.use('/api/social-image',      socialImageRoutes)
app.use('/api/feature-flags',    featureFlagsRoutes)
app.use('/api/marketing',        marketingRoutes)
app.use('/api/public',           publicReportRoutes)
app.use('/api/public',           publicFinanzasRoutes)
app.use('/api/public',           publicBlogRoutes)
app.use('/api/public',           publicProposalRoutes)
app.use('/api/public',           publicLeadsRoutes)
app.use('/api/public',           publicClientPortalRoutes)
app.use('/api/public',           publicFilesRoutes)
app.use('/api/public',           publicPricingRoutes)
app.use('/api/public',           whatsappMediaPublicRoutes)
app.use('/api/public',           whatsappClickPublicRoutes)
app.use('/api/public',           chatAttachmentPublicRoutes)
app.use('/api/public',           publicMailingRoutes)

// Tracking de eventos de conversión (público, sin auth — captura signups, CTA clicks, etc.)
const eventsController = require('./controllers/events.controller')
app.post('/api/events', eventsController.track)

app.use('/api/billing',          billingRoutes)
app.use('/api/superadmin',        superadminRoutes)
app.use('/api/legal',             legalRoutes)
app.use('/api/landing',           landingRoutes)
app.use('/api/eos',              eosRoutes)
app.use('/api/processes',        processesRoutes)
app.use('/api/gamification',     gamificationRoutes)
app.use('/api/ventas',           ventasRoutes)
app.use('/api/contenido',        contenidoRoutes)
app.use('/api/calendar',         calendarRoutes)
app.use('/api/finanzas',         finanzasRoutes)
app.use('/api/chat',             chatRoutes)
app.use('/api/search',           searchRoutes)
app.use('/api/whatsapp',         whatsappRoutes)
app.use('/api/whatsapp-proyectos', projectWhatsappRoutes)

// MCP (Grok u otro cliente compatible) — auth propia (token estático), ver mcp/auth.js
app.use('/api/mcp',              mcpRoutes)
// Autoadministración de esos tokens desde el perfil propio — auth normal (JWT de sesión)
app.use('/api/mcp-tokens',       mcpTokensRoutes)
app.use('/api/agent-folders',    agentFoldersRoutes)
app.use('/api/agents',           agentsRoutes)

// Healthcheck de Railway: estático a propósito (no mira la base). Ver lib/healthReady.js.
app.get('/api/health', (_, res) => res.json({ ok: true }))
// Para el monitoreo externo: consulta la base. Limitador propio porque cada pedido la toca.
const healthReadyLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false })
app.get('/api/health/ready', healthReadyLimiter, require('./lib/healthReady').healthReady)

// Violaciones de la CSP de la app (frontend/vercel.json, en Report-Only). Sin auth:
// las manda el navegador. Limitador propio para que no llene los logs.
const cspReportLimiter = rateLimit({ windowMs: 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false })
app.post(
  '/api/csp-report',
  cspReportLimiter,
  express.json({ type: ['application/csp-report', 'application/reports+json'], limit: '32kb' }),
  require('./lib/cspReport').handleCspReport,
)

const { handlePrismaError } = require('./lib/prismaError')
const { isUpstreamError, httpStatusFor } = require('./lib/upstreamError')

app.use((err, req, res, next) => {
  if (err.code?.startsWith?.('P2') && handlePrismaError(err, res)) return

  const isProd = process.env.NODE_ENV === 'production'
  const message = isUpstreamError(err)
    ? 'Un servicio externo no está disponible en este momento. Intentá de nuevo más tarde.'
    : isProd && !err.isOperational && !err.expose
      ? 'Internal server error'
      : (err.message || 'Internal server error')
  const status = httpStatusFor(err)
  // Solo un 5xx es un error del servidor y merece stack por stderr (Railway pinta
  // de rojo todo lo que sale por ahí). Un 4xx es una respuesta esperable —"ya tenés
  // una tarea en curso", un origen fuera de CORS, un JSON mal formado— y va en una
  // línea por stdout: antes cada uno dejaba 15 líneas de stack y tapaba los errores
  // de verdad.
  if (status >= 500) {
    console.error('[error]', err.code ?? err.message, '\n', err.stack ?? '')
    // Solo los 5xx van al monitoreo (un 4xx no es un error del servidor).
    require('./lib/monitoring').captureError(err, { req })
  } else {
    console.log(`[http ${status}] ${req.method} ${req.originalUrl?.split('?')[0]} · ${err.message}${err.origin ? ` · origin ${err.origin}` : ''}`)
  }
  res.status(status).json({ error: message })
})

module.exports = app
