/**
 * Handlers globales del proceso. Los instala `src/index.js` (no `app.js`: los
 * tests y los scripts no los necesitan).
 *
 * - `unhandledRejection`: se loguea y el proceso sigue. Sin handler, Node ≥15 tira
 *   abajo el backend entero por una promesa sin `catch` — típicamente un trabajo
 *   fire-and-forget (`setImmediate`, un aviso, un log) que falló — y corta todas
 *   las requests en vuelo por algo que solo afectaba a esa tarea.
 * - `uncaughtException`: el proceso quedó en un estado desconocido, así que se
 *   loguea y se cierra de forma ordenada con código 1, para que Railway reinicie
 *   (con código 0 la política "on failure" no lo haría).
 */

function describe(err) {
  if (err instanceof Error) return err.stack || `${err.name}: ${err.message}`
  try { return `valor no-Error: ${JSON.stringify(err)}` } catch { return `valor no-Error: ${String(err)}` }
}

/**
 * @param {object} opts
 * @param {(reason: string, exitCode: number) => void} opts.shutdown cierre ordenado
 * @param {object} [opts.proc]   proceso donde instalar (inyectable para tests)
 * @param {object} [opts.logger] destino de los logs (inyectable para tests)
 */
// El monitoreo (lib/monitoring.js) se reporta desde acá y no con las integraciones
// del SDK para estos eventos, que cambian cómo termina el proceso. El cierre ordenado
// hace el flush antes de salir.
function capture(err, kind) {
  try { require('./monitoring').captureError(err instanceof Error ? err : new Error(describe(err)), { tags: { process: kind } }) } catch { /* idem */ }
}

function installProcessHandlers({ shutdown, proc = process, logger = console }) {
  const onRejection = (reason) => {
    try { logger.error(`[process] unhandledRejection (el proceso sigue): ${describe(reason)}`) } catch { /* nunca tirar desde acá */ }
    capture(reason, 'unhandledRejection')
  }
  const onException = (err, origin) => {
    try { logger.error(`[process] uncaughtException (${origin || 'uncaughtException'}) — cerrando: ${describe(err)}`) } catch { /* idem */ }
    capture(err, 'uncaughtException')
    shutdown('uncaughtException', 1)
  }
  proc.on('unhandledRejection', onRejection)
  proc.on('uncaughtException', onException)
  return { onRejection, onException }
}

module.exports = { installProcessHandlers, describe }
