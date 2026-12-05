/**
 * Secretos de la cuenta (`User.password` y `User.totpSecret`).
 *
 * `lib/prisma.js` los omite en TODAS las consultas (omit global): así ninguna
 * respuesta puede arrastrarlos por un `findFirst` sin `select` o un `...user`.
 * Antes pasó: el alta directa de miembros devolvía el User completo con el hash y
 * el secret del 2FA.
 *
 * Quien de verdad los necesita (login, 2FA, reset, re-autenticación) los pide
 * explícitamente con `omit: WITH_SECRETS`, y usa `checkPassword` / `hasMfa` /
 * `readSecret`, que FALLAN CERRADO si el campo no vino: un `totpSecret` omitido
 * por error se leería como "sin 2FA" y el segundo factor se saltearía en silencio.
 * Omitido = la clave no está en el objeto; sin 2FA = la clave está y vale null.
 */
const bcrypt = require('bcryptjs')

const WITH_SECRETS = Object.freeze({ password: false, totpSecret: false })

function assertLoaded(user, field) {
  if (user && !Object.prototype.hasOwnProperty.call(user, field)) {
    throw new Error(`User.${field} no vino en la consulta: pedilo con omit: WITH_SECRETS (lib/userSecrets.js)`)
  }
}

/** Compara contra el hash guardado. Sin contraseña cargada (cuenta solo-Google) → false. */
async function checkPassword(user, plain) {
  if (!user) return false
  assertLoaded(user, 'password')
  if (typeof plain !== 'string' || !plain || !user.password) return false
  return bcrypt.compare(plain, user.password)
}

module.exports = { WITH_SECRETS, assertLoaded, checkPassword }
