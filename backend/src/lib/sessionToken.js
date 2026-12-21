const jwt = require('jsonwebtoken')

/**
 * El token de SESIÓN de la app: un solo lugar que lo firma (antes eran cuatro
 * copias: login, aceptar invitación, registrar workspace y cambiar contraseña).
 *
 * Dura 12 h, pero se renueva sin pedir nada mientras se use la app
 * (`POST /api/auth/refresh`, el frontend lo llama cuando falta poco y hubo
 * actividad). La renovación tiene un tope: `authAt` es el momento del último
 * ingreso REAL (contraseña, Google, código del 2FA) y pasados 30 días hay que
 * volver a entrar, aunque la app se use todos los días (decisión del dueño,
 * auditoría 6.1). Renovar o cambiar de workspace conserva `authAt`; un ingreso
 * nuevo lo pone en ahora. El token nunca vence después del tope.
 *
 * Invariante de lib/jwt.js: un token de sesión NO lleva `purpose`.
 */
const SESSION_TTL_SECONDS = 12 * 3600
const MAX_SESSION_DAYS = 30
const MAX_SESSION_SECONDS = MAX_SESSION_DAYS * 24 * 3600

const nowSeconds = () => Math.floor(Date.now() / 1000)

/** Cuándo fue el último ingreso real de este token (los viejos no traen `authAt`: su `iat`). */
function sessionAuthAt(decoded) {
  return Number(decoded?.authAt ?? decoded?.iat) || null
}

function sessionExpired(authAt, now = nowSeconds()) {
  return authAt == null || now - authAt >= MAX_SESSION_SECONDS
}

/**
 * Firma un token de sesión. `authAt` (segundos): pasarlo solo al renovar o cambiar
 * de workspace; sin él, es un ingreso nuevo.
 */
function signSessionToken(user, member, workspace, { authAt } = {}) {
  const now = nowSeconds()
  const since = authAt ?? now
  const exp = Math.min(now + SESSION_TTL_SECONDS, since + MAX_SESSION_SECONDS)
  return jwt.sign(
    {
      userId: user.id,
      workspaceId: workspace.id,
      role: member.role,           // "owner" | "admin" | "member"
      teamRole: member.teamRole,   // "DESIGNER" | "CM" etc.
      isSuperAdmin: user.isSuperAdmin ?? false,
      name: user.name,
      email: user.email,
      authAt: since,
      exp,
    },
    process.env.JWT_SECRET,
    { algorithm: 'HS256' },
  )
}

module.exports = { signSessionToken, sessionAuthAt, sessionExpired, SESSION_TTL_SECONDS, MAX_SESSION_DAYS, MAX_SESSION_SECONDS }
