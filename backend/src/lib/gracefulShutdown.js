/**
 * Cierre ordenado del proceso (auditoría 8.1). Railway manda SIGTERM en cada deploy.
 *
 * Antes se esperaba a `server.close()` y recién en su callback se guardaban los
 * documentos colaborativos y se desconectaba Prisma. Pero `server.close()` no
 * termina mientras haya un websocket abierto (Socket.IO o Hocuspocus), y Socket.IO
 * nunca se cerraba: con alguien conectado el callback no llegaba, el timeout de 15 s
 * mataba el proceso y lo escrito en la ventana de guardado de los documentos se
 * perdía.
 *
 * Orden nuevo, cada paso con su propio tope y sin que la falla de uno frene al resto:
 *   1. dejar de tomar crons (los que están corriendo siguen hasta que el proceso sale)
 *   2. guardar los documentos de Hocuspocus y cortar sus conexiones
 *   3. cerrar Socket.IO
 *   4. cerrar el servidor HTTP (drena los pedidos en vuelo)
 *   5. liberar las leases de cron de este proceso, para que otra instancia las tome
 *      sin esperar a que venzan
 *   6. desconectar Prisma
 * Y un tope total: si algo se cuelga igual, se sale con código 1.
 */

function withTimeout(promise, ms, label) {
  let timer
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}: no terminó en ${ms} ms`)), ms)
      timer.unref?.()
    }),
  ]).finally(() => clearTimeout(timer))
}

function closeHttpServer(server) {
  return new Promise((resolve, reject) => {
    // Las conexiones keep-alive ociosas no traen pedidos: se cierran ya, así no
    // retienen el cierre hasta su propio timeout.
    server.closeIdleConnections?.()
    server.close((err) => (err && err.code !== 'ERR_SERVER_NOT_RUNNING' ? reject(err) : resolve()))
  })
}

/**
 * @param {object} deps
 * @param {import('http').Server} deps.server
 * @param {() => void} deps.stopCrons
 * @param {() => Promise<void>} deps.closeCollab
 * @param {() => Promise<void>} deps.closeSockets
 * @param {() => Promise<void>} deps.releaseLeases
 * @param {() => Promise<void>} deps.disconnectDb
 * @param {() => Promise<void>} [deps.flushMonitoring] manda los errores pendientes (lib/monitoring.js)
 * @param {(code: number) => void} [deps.exit]
 * @param {object} [deps.logger]
 * @param {number} [deps.stepTimeoutMs]  tope de cada paso
 * @param {number} [deps.totalTimeoutMs] tope de todo el cierre
 * @returns {(signal: string, exitCode?: number) => Promise<void>}
 */
function createShutdown({
  server, stopCrons, closeCollab, closeSockets, releaseLeases, disconnectDb,
  flushMonitoring = async () => {},
  exit = (code) => process.exit(code), logger = console,
  stepTimeoutMs = 5000, totalTimeoutMs = 15000,
}) {
  let started = null

  return function shutdown(signal, exitCode = 0) {
    if (started) return started
    logger.log(`[shutdown] ${signal} recibido — cierre ordenado...`)

    const forced = setTimeout(() => {
      logger.error(`[shutdown] Tope de ${totalTimeoutMs / 1000}s — forzando salida.`)
      server.closeAllConnections?.()
      exit(1)
    }, totalTimeoutMs)
    forced.unref?.()

    const steps = [
      ['dejar de tomar crons', async () => stopCrons()],
      ['guardar documentos colaborativos', closeCollab],
      ['cerrar Socket.IO', closeSockets],
      ['cerrar el servidor HTTP', () => closeHttpServer(server)],
      ['liberar leases de cron', releaseLeases],
      ['desconectar Prisma', disconnectDb],
      // Último: así llega también lo que falló en los pasos de arriba.
      ['mandar errores pendientes al monitoreo', flushMonitoring],
    ]

    started = (async () => {
      let failed = false
      for (const [label, fn] of steps) {
        try {
          await withTimeout(fn(), stepTimeoutMs, label)
        } catch (err) {
          failed = true
          logger.error(`[shutdown] ${label}: ${err.message}`)
          // Si el HTTP no drenó a tiempo, se cortan las conexiones que quedan.
          if (label === 'cerrar el servidor HTTP') server.closeAllConnections?.()
        }
      }
      clearTimeout(forced)
      logger.log(failed ? '[shutdown] Cierre completado con errores.' : '[shutdown] Cierre limpio completado.')
      exit(exitCode)
    })()
    return started
  }
}

module.exports = { createShutdown, withTimeout }
