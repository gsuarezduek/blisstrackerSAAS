// Arma la base de tests desde cero, una vez por corrida:
// 1. `prisma db push --force-reset`: el schema tal cual schema.prisma. No se usa
//    `migrate deploy` porque la cadena de migraciones no corre desde una base vacía
//    (ver scripts/apply-partial-indexes.js).
// 2. Los índices parciales que solo existen en el SQL de las migraciones.
const { execSync } = require('child_process')
const path = require('path')
const { testDatabaseUrl } = require('./testDatabaseUrl')

module.exports = async () => {
  const url = testDatabaseUrl()
  const env = { ...process.env, DATABASE_URL: url }
  execSync('npx prisma db push --force-reset --skip-generate --accept-data-loss', {
    cwd: path.join(__dirname, '..', '..'), env, stdio: 'pipe',
  })
  const { PrismaClient } = require('@prisma/client')
  const prisma = new PrismaClient({ datasources: { db: { url } } })
  try {
    const { applyPartialIndexes } = require('../../scripts/apply-partial-indexes')
    await applyPartialIndexes(prisma, { logger: { log: () => {} } })
  } finally {
    await prisma.$disconnect()
  }
}
