module.exports = {
  testEnvironment: 'node',
  testMatch: ['**/tests/**/*.test.js'],
  // tests/db/ corre contra Postgres real, con su propia config (jest.db.config.js).
  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/tests/db/'],
  setupFilesAfterEnv: ['<rootDir>/tests/setup.js'],
}
