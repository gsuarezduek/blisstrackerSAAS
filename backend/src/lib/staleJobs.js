/**
 * Trabajos colgados: corridas que quedaron en `pending`/`running` para siempre.
 *
 * Los análisis largos (auditoría GEO, investigación de un lead, verificación de
 * backlinks, zip de facturas, etc.) crean su fila en `pending`/`running` y corren con `setImmediate`
 * DENTRO del proceso web. Si el proceso muere a mitad (un deploy, un crash), nadie
 * los termina: la fila queda "en curso" para siempre, la UI muestra el spinner sin
 * fin y algunos botones se traban porque creen que ya hay una corrida activa.
 *
 * `sweepStaleJobs` pasa a `failed` (o al estado de error del modelo) las filas sin
 * novedad desde hace más de `maxAgeMs`. "Sin novedad" se mide con `updatedAt`, que
 * cada servicio refresca al escribir su progreso en `errorMsg`; así un trabajo largo
 * que sigue avanzando nunca se barre. Los modelos sin `updatedAt` usan su fecha de
 * arranque con un margen más amplio.
 *
 * Corre al arrancar el servidor y cada 15 minutos (`index.js`): al arrancar solo
 * no alcanza, porque en un deploy la instancia nueva arranca MIENTRAS la vieja
 * todavía está trabajando, y lo que la vieja deja cortado recién es "viejo" un rato
 * después.
 */
const prisma = require('./prisma')

const MIN = 60 * 1000
const STALE_MSG = 'Se interrumpió (el servidor se reinició mientras corría). Volvé a lanzarlo.'

/**
 * model:    delegado de Prisma.
 * statuses: estados "en curso".
 * failed:   estado de error del modelo.
 * dateField + maxAgeMs: desde cuándo se considera abandonado.
 * extra:    condición adicional del where.
 */
const STALE_JOB_MODELS = [
  { model: 'geoAudit',            statuses: ['pending', 'running'], failed: 'failed', dateField: 'updatedAt', maxAgeMs: 30 * MIN },
  { model: 'geoCompetitorAudit',  statuses: ['pending', 'running'], failed: 'failed', dateField: 'updatedAt', maxAgeMs: 30 * MIN },
  { model: 'geoVisibilityRun',    statuses: ['pending', 'running'], failed: 'failed', dateField: 'updatedAt', maxAgeMs: 30 * MIN },
  { model: 'onPageAudit',         statuses: ['pending', 'running'], failed: 'failed', dateField: 'updatedAt', maxAgeMs: 30 * MIN },
  { model: 'contentGap',          statuses: ['pending', 'running'], failed: 'failed', dateField: 'updatedAt', maxAgeMs: 30 * MIN },
  { model: 'cannibalReport',      statuses: ['pending', 'running'], failed: 'failed', dateField: 'updatedAt', maxAgeMs: 30 * MIN },
  { model: 'leadResearch',        statuses: ['pending', 'running'], failed: 'failed', dateField: 'updatedAt', maxAgeMs: 30 * MIN },
  { model: 'backlinkJob',         statuses: ['pending', 'running'], failed: 'failed', dateField: 'updatedAt', maxAgeMs: 30 * MIN },
  { model: 'financeExportJob',    statuses: ['pending', 'running'], failed: 'failed', dateField: 'updatedAt', maxAgeMs: 30 * MIN },
  // Sin updatedAt: se mide desde el arranque. PageSpeed tarda menos de un minuto;
  // el refresco masivo recorre muchos proyectos × fuentes y puede tardar bastante.
  { model: 'pageSpeedResult',     statuses: ['running'], failed: 'error',  dateField: 'createdAt', maxAgeMs: 30 * MIN },
  { model: 'marketingRefreshJob', statuses: ['running'], failed: 'failed', dateField: 'startedAt', maxAgeMs: 3 * 60 * MIN, finishedField: 'finishedAt' },
]

/**
 * @returns {Promise<Record<string, number>>} filas barridas por modelo (solo las > 0).
 */
async function sweepStaleJobs({ now = new Date(), logger = console } = {}) {
  const swept = {}
  for (const cfg of STALE_JOB_MODELS) {
    const where = {
      status: { in: cfg.statuses },
      [cfg.dateField]: { lt: new Date(now.getTime() - cfg.maxAgeMs) },
    }
    const data = { status: cfg.failed, errorMsg: STALE_MSG }
    if (cfg.finishedField) data[cfg.finishedField] = now
    try {
      const { count } = await prisma[cfg.model].updateMany({ where, data })
      if (count > 0) swept[cfg.model] = count
    } catch (err) {
      // Un modelo que falla no frena el barrido de los demás.
      logger.error(`[StaleJobs] ${cfg.model}: ${err.message}`)
    }
  }
  const total = Object.values(swept).reduce((a, b) => a + b, 0)
  if (total > 0) logger.log(`[StaleJobs] ${total} trabajo(s) colgado(s) pasados a error:`, swept)
  return swept
}

module.exports = { sweepStaleJobs, STALE_JOB_MODELS, STALE_MSG }
