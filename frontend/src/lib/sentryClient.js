// Lo único del SDK que usa lib/monitoring.js. Importar por nombre (y no el paquete
// entero con `import('@sentry/react')`) deja que Vite descarte replay y tracing:
// el chunk queda en una fracción del tamaño. Se carga solo si hay DSN.
export { init, captureException } from '@sentry/react'
