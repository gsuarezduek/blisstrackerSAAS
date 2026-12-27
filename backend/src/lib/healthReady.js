/**
 * `GET /api/health/ready` (auditoría 9.2): ¿el backend puede atender de verdad?
 * Consulta la base con un `SELECT 1` y un tope de tiempo.
 *
 * Es para el monitoreo EXTERNO (un uptime check que avise si la app está caída).
 * **No es el healthcheck de Railway**, que sigue siendo `/api/health` (estático): si
 * Railway mirara este, una caída de la base haría que reinicie el backend en
 * cadena, sin arreglar nada y cortando lo que sí funciona (sockets, colas en memoria).
 * El error no se detalla en la respuesta (es pública): solo `db: 'down'`.
 */
const prisma = require('./prisma')

const DB_TIMEOUT_MS = 3000

async function checkReady({ timeoutMs = DB_TIMEOUT_MS, db = prisma } = {}) {
  const started = Date.now()
  let timer
  try {
    await Promise.race([
      db.$queryRaw`SELECT 1`,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs) }),
    ])
    return { ok: true, db: 'ok', latencyMs: Date.now() - started }
  } catch (err) {
    console.error('[health/ready] la base no responde:', err.message)
    return { ok: false, db: 'down' }
  } finally {
    clearTimeout(timer)
  }
}

async function healthReady(req, res) {
  const result = await checkReady()
  res.set('Cache-Control', 'no-store')
  res.status(result.ok ? 200 : 503).json(result)
}

module.exports = { checkReady, healthReady, DB_TIMEOUT_MS }
