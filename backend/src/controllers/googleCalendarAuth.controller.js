const { OAuth2Client } = require('google-auth-library')
const jwt              = require('jsonwebtoken')
const { signState, verifyState } = require('../lib/oauthState')
const prisma           = require('../lib/prisma')
const { encrypt }      = require('../lib/encryption')
const { oauthReturnBase } = require('../lib/publicUrls')
const { NEEDS_RECONNECT } = require('../services/googleCalendarToken.service')
const { releaseCalendarConnection } = require('../services/googleCalendarRetention.service')
const { previewRelease } = require('../services/googleRevoke.service')

// Conexión OAuth de Google Calendar — POR PERSONA (no por proyecto, a diferencia
// de integrations.controller.js que gestiona GA4/Ads/GSC/YouTube vía
// ProjectIntegration). Mismo mecanismo de state JWT + intercambio de code que esos,
// pero sin projectId ni propagación entre proyectos (acá no aplica).
//
// Scope `calendar.events.owned` ("ver, crear, cambiar y borrar eventos en los
// calendarios de Google que te pertenecen"), no `calendar.events` ("todos tus
// calendarios"): solo usamos el `primary` de la persona, que siempre es suyo, y
// Google pide el scope más acotado que alcance. Cubre todos los métodos que se
// usan (events.insert/update/patch/delete/list/instances). Las conexiones hechas
// con el scope viejo se pasaron a `missing_scope` (migración
// google_calendar_events_owned_scope) para que reconecten.
//
// ⚠️ Es un scope SENSIBLE: hasta que Google lo verifique, la conexión solo
// funciona para la cuenta del desarrollador o usuarios de prueba agregados a
// mano. Estado de la verificación: docs/claude/integrations-oauth.md.
const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events.owned'
const SCOPES = [
  CALENDAR_SCOPE,
  'openid',
  'email',
]
const MISSING_SCOPE_MESSAGE = 'No diste permiso al calendario. Volvé a conectar y dejá tildada la casilla de Google Calendar en la pantalla de Google.'

function buildRedirectUri() {
  const base = process.env.BACKEND_URL || 'http://localhost:3001'
  return `${base}/api/calendar/google/callback`
}

function buildOAuthClient() {
  return new OAuth2Client(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    buildRedirectUri(),
  )
}

// GET /api/calendar/google/auth-url
async function getAuthUrl(req, res, next) {
  try {
    const state = signState({ workspaceId: req.workspace.id, slug: req.workspace.slug, userId: req.user.userId })
    const client = buildOAuthClient()
    const url = client.generateAuthUrl({
      access_type: 'offline',
      scope:       SCOPES,
      state,
      prompt:      'consent', // fuerza refresh_token siempre
    })
    res.json({ url })
  } catch (err) { next(err) }
}

// GET /api/calendar/google/callback — SIN auth, Google redirige acá directo.
async function handleCallback(req, res, next) {
  const { code, state, error } = req.query
  const frontendBase = oauthReturnBase()

  if (error) {
    return res.redirect(`${frontendBase}/oauth-result?error=${encodeURIComponent(error)}`)
  }

  try {
    let statePayload
    try {
      statePayload = verifyState(state)
    } catch {
      return res.redirect(`${frontendBase}/oauth-result?error=invalid_state`)
    }
    const { workspaceId, userId } = statePayload

    const client = buildOAuthClient()
    const { tokens } = await client.getToken(code)

    // La pantalla de Google deja destildar el permiso del calendario y la conexión
    // "anda" igual (el token sirve para openid/email), pero cada pedido al
    // calendario da 403. Si no vino el scope, no se guarda nada: se le dice ahí
    // mismo qué pasó, en vez de que se entere semanas después por un evento que no
    // aparece. Si ya tenía una conexión, queda como estaba.
    // Comparación exacta por elemento: `calendar.events` (el scope viejo, más
    // amplio) no cuenta, y un String.includes sobre la lista entera lo confundiría
    // con `calendar.events.owned`.
    const granted = String(tokens.scope || '').split(/\s+/)
    if (tokens.scope && !granted.includes(CALENDAR_SCOPE)) {
      return res.redirect(`${frontendBase}/oauth-result?error=${encodeURIComponent(MISSING_SCOPE_MESSAGE)}&type=google_calendar`)
    }

    const encAccessToken  = tokens.access_token  ? encrypt(tokens.access_token)  : null
    const encRefreshToken = tokens.refresh_token ? encrypt(tokens.refresh_token) : undefined
    const expiresAt       = tokens.expiry_date   ? new Date(tokens.expiry_date)  : null
    const idPayload    = tokens.id_token ? (jwt.decode(tokens.id_token) || {}) : {}
    const accountEmail = idPayload.email || null
    // `sub` de la cuenta: para saber, al desconectar, si sigue conectada en otro lado
    // antes de revocar el acceso en Google (googleRevoke.service).
    const accountId    = idPayload.sub || null

    await prisma.googleCalendarConnection.upsert({
      where:  { userId_workspaceId: { userId, workspaceId } },
      update: { accessToken: encAccessToken, refreshToken: encRefreshToken, expiresAt, accountEmail, accountId, status: 'active', needsReconnectSince: null },
      create: { userId, workspaceId, accessToken: encAccessToken, refreshToken: encRefreshToken, expiresAt, accountEmail, accountId, status: 'active' },
    })

    // Reconectó: el aviso de "se desconectó" ya no aplica, y su calendario de Google
    // se refresca en el próximo pedido en vez de esperar a que venza la frescura
    // (el último intento fallido había dejado lastSyncAt recién puesto).
    await Promise.all([
      prisma.notification.updateMany({
        where: { userId, workspaceId, type: 'CALENDAR_CONNECTION', read: false },
        data:  { read: true },
      }),
      prisma.externalCalendar.updateMany({
        where: { userId, workspaceId, source: 'google' },
        data:  { lastSyncAt: null },
      }),
    ]).catch(err => console.error('[GoogleCalendarAuth] Limpieza post-reconexión falló:', err.message))

    res.redirect(`${frontendBase}/oauth-result?success=true&type=google_calendar`)
  } catch (err) {
    res.redirect(`${frontendBase}/oauth-result?error=${encodeURIComponent(err.message)}`)
  }
}

// GET /api/calendar/google/status
async function getStatus(req, res, next) {
  try {
    const connection = await prisma.googleCalendarConnection.findUnique({
      where:  { userId_workspaceId: { userId: req.user.userId, workspaceId: req.workspace.id } },
      select: { accountEmail: true, status: true, connectedAt: true },
    })
    res.json({
      connected:      !!connection && connection.status === 'active',
      accountEmail:   connection?.accountEmail ?? null,
      status:         connection?.status ?? null,
      // Hay conexión pero está caída (`expired` | `missing_scope`): la UI muestra
      // el aviso con "Reconectar" en Calendario y en Mis calendarios.
      needsReconnect: !!connection && NEEDS_RECONNECT.includes(connection.status),
    })
  } catch (err) { next(err) }
}

// GET /api/calendar/google/usage — antes de desconectar: dónde más sigue conectada
// esta cuenta de Google. `[]` = desconectar le saca el acceso a BlissTracker en Google.
async function getUsage(req, res, next) {
  try {
    const connection = await prisma.googleCalendarConnection.findUnique({
      where:  { userId_workspaceId: { userId: req.user.userId, workspaceId: req.workspace.id } },
      select: { id: true },
    })
    if (!connection) return res.json({ stillConnectedIn: [], unknownAccount: false })
    res.json(await previewRelease({ calendarId: connection.id, viewer: { workspaceId: req.workspace.id, userId: req.user.userId } }))
  } catch (err) { next(err) }
}

// DELETE /api/calendar/google
// Borra la copia de los eventos de Google, desvincula las reuniones empujadas (no
// las borra ni acá ni en Google) y revoca el acceso en Google si esta cuenta no
// sigue conectada en otro lado. Ver googleCalendarRetention.service.
async function disconnect(req, res, next) {
  try {
    const r = await releaseCalendarConnection({
      userId:      req.user.userId,
      workspaceId: req.workspace.id,
      viewer:      { workspaceId: req.workspace.id, userId: req.user.userId },
    })
    res.json({ ok: true, revoked: !!r.revoked, stillConnectedIn: r.stillConnectedIn || [] })
  } catch (err) { next(err) }
}

module.exports = { getAuthUrl, handleCallback, getStatus, getUsage, disconnect }
