const { PrismaClient } = require('@prisma/client')
const { notificationExtension } = require('./notificationEmitter')

// Los secretos de la cuenta no salen en ninguna consulta salvo que se pidan
// explícitamente (`omit: WITH_SECRETS`, ver lib/userSecrets.js). Un `select` que
// los nombra también los trae.
const prisma = new PrismaClient({
  omit: { user: { password: true, totpSecret: true } },
}).$extends(notificationExtension)

module.exports = prisma
