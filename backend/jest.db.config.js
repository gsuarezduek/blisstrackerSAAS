// Suite contra Postgres REAL (auditoría 9.3): `npm run test:db`. La suite normal
// (`npm test`, Prisma mockeado) no la corre. Necesita TEST_DATABASE_URL apuntando a
// una base que se llame `…_test`: el globalSetup la BORRA y la vuelve a armar.
// Ver tests/db/README.md.
module.exports = {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/tests/db/**/*.test.js'],
  globalSetup: '<rootDir>/tests/db/globalSetup.js',
  setupFilesAfterEnv: ['<rootDir>/tests/db/setup.js'],
  maxWorkers: 1, // una sola base: los archivos corren de a uno
  testTimeout: 20000,
}
