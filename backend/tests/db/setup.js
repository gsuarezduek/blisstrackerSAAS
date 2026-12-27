// Corre antes de cada archivo de la suite contra Postgres real. Sin mocks de Prisma:
// el singleton (src/lib/prisma.js) se conecta a la base de tests.
const { testDatabaseUrl } = require('./testDatabaseUrl')

process.env.DATABASE_URL   = testDatabaseUrl()
process.env.JWT_SECRET     = 'test-secret-key-for-jest'
process.env.NODE_ENV       = 'test'
process.env.RESEND_API_KEY = 're_test_dummy_key_for_jest'
process.env.ENCRYPTION_KEY = '0'.repeat(64)
delete process.env.SENTRY_DSN

// Sin parche de supertest: desde la 7.3 escucha en 127.0.0.1 (ver tests/setup.js).

afterAll(async () => {
  await require('../../src/lib/prisma').$disconnect()
})
