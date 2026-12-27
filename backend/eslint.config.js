// Lint del backend (auditoría 9.4): pocas reglas, todas en AVISO, y un tope de
// avisos en `npm run lint` (`--max-warnings`) que solo puede bajar: un cambio que
// agrega avisos rompe CI; uno que los arregla baja el número en package.json.
const js = require('@eslint/js')
const globals = require('globals')

module.exports = [
  { ignores: ['node_modules/**', 'coverage/**', 'prisma/migrations/**'] },
  {
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'commonjs', globals: { ...globals.node } },
    plugins: { js },
    rules: {
      'no-undef': 'error',
      // `_algo` = sin usar a propósito; los `catch (err)` sin usar no avisan.
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
    },
  },
  {
    files: ['tests/**/*.js', '**/*.test.js'],
    languageOptions: { globals: { ...globals.node, ...globals.jest } },
  },
]
