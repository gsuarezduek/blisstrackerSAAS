const { verifyToken, isImpersonation } = require('../lib/jwt')
const { sessionRevoked } = require('../lib/sessionFreshness')

async function auth(req, res, next) {
  const header = req.headers.authorization
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No token provided', code: 'NO_SESSION' })
  }
  try {
    const token = header.slice(7)
    req.user = verifyToken(token)
    // req.user contiene: { userId, workspaceId, role, isSuperAdmin, iat, exp }
  } catch {
    // `code`: el frontend distingue "venció la sesión" (pide reingresar sin perder la
    // pantalla) de un 401 de credenciales (contraseña mal en el login, etc.).
    return res.status(401).json({ error: 'Invalid token', code: 'SESSION_INVALID' })
  }
  if (await sessionRevoked(req.user)) {
    return res.status(401).json({ error: 'Invalid token', code: 'SESSION_EXPIRED' })
  }
  next()
}

// La sesión de soporte mira el workspace, no administra la cuenta de la persona.
function rejectImpersonation(req, res, next) {
  if (isImpersonation(req.user)) {
    return res.status(403).json({ error: 'Esta acción no está disponible en una sesión de soporte.' })
  }
  next()
}

// Como `auth`, pero nunca bloquea la request: si hay un JWT válido lo deja en
// req.user, si no hay token o es inválido/expirado sigue igual (req.user queda
// undefined). Para rutas públicas que cambian de comportamiento cuando quien
// pega ya tiene sesión (ej. crear workspace estando logueado).
async function optionalAuth(req, res, next) {
  const header = req.headers.authorization
  if (header && header.startsWith('Bearer ')) {
    try {
      const decoded = verifyToken(header.slice(7))
      if (!(await sessionRevoked(decoded))) req.user = decoded
    } catch {
      // token inválido/expirado: seguimos como anónimo, no bloqueamos la ruta pública
    }
  }
  next()
}

module.exports = { auth, optionalAuth, rejectImpersonation }
