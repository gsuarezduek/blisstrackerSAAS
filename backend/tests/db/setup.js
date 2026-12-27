// Corre antes de cada archivo de la suite contra Postgres real. Sin mocks de Prisma:
// el singleton (src/lib/prisma.js) se conecta a la base de tests.
const { testDatabaseUrl } = require('./testDatabaseUrl')

process.env.DATABASE_URL   = testDatabaseUrl()
process.env.JWT_SECRET     = 'test-secret-key-for-jest'
process.env.NODE_ENV       = 'test'
process.env.RESEND_API_KEY = 're_test_dummy_key_for_jest'
process.env.ENCRYPTION_KEY = '0'.repeat(64)
delete process.env.SENTRY_DSN

// Mismo arreglo de supertest que tests/setup.js (conectar por ::1 si escucha en IPv6).
const SupertestTest = require('supertest/lib/test')
SupertestTest.prototype.serverAddress = function serverAddress(app, p) {
  if (!app.address()) this._server = app.listen(0)
  const { port, family } = app.address()
  const host = family === 'IPv6' || family === 6 ? '[::1]' : '127.0.0.1'
  return `http://${host}:${port}${p}`
}

afterAll(async () => {
  await require('../../src/lib/prisma').$disconnect()
})
