const prisma = require('./prisma')
const { prevMonthStr } = require('./monthUtils')
const { DEFAULT_TZ } = require('../utils/dates')

// Registro de ejecuciones de trabajos automáticos (`JobRun`, auditoría 8.2).
//
// La cadena mensual del día 1° (`MONTHLY_CHAIN`, index.js) son 18 trabajos en serie
// que recorren proyectos y workspaces durante horas. Un deploy en el medio la cortaba
// y el resto del mes quedaba sin procesar: nadie sabía hasta dónde había llegado.
// Ahora cada paso, y cada proyecto o workspace dentro de un paso, deja una fila
// `(job, period, scopeId)`:
//   - lo que quedó `done` se saltea al volver a correr;
//   - lo `failed` (o `running` de una corrida que murió) se reintenta, hasta
//     MAX_ATTEMPTS intentos;
//   - un paso con alcances fallidos que todavía tienen intentos queda `failed`, así
//     la corrida de recuperación (index.js, días 1 a 3) lo vuelve a ejecutar y solo
//     procesa lo que falta.
// `scopeId` es '' para el paso entero (Postgres no considera iguales dos NULL en un
// índice único, así que una clave nullable no evitaría duplicados).

const MAX_ATTEMPTS = 3

/** Período de la cadena: el mes que se cierra, "YYYY-MM", en la zona por defecto. */
function chainPeriod(now = new Date()) {
  const current = now.toLocaleDateString('en-CA', { timeZone: DEFAULT_TZ }).slice(0, 7)
  return prevMonthStr(current)
}

function errorText(err) {
  return String(err?.message || err).slice(0, 1000)
}

/**
 * Corre `fn` para un alcance de un trabajo, salvo que ya esté hecho o haya agotado
 * los intentos. Devuelve `{ skipped: true }` si no corrió, o `{ skipped: false,
 * result }`. Si `fn` falla, registra el error y lo vuelve a lanzar: el llamador
 * sigue con su propio try/catch y su log.
 */
async function runScope(job, period, scopeId, fn, { maxAttempts = MAX_ATTEMPTS } = {}) {
  const key = { job_period_scopeId: { job, period, scopeId: String(scopeId) } }
  const prev = await prisma.jobRun.findUnique({ where: key })
  if (prev?.status === 'done') return { skipped: true, reason: 'done' }
  if (prev && prev.attempts >= maxAttempts) return { skipped: true, reason: 'attempts' }

  const startedAt = new Date()
  await prisma.jobRun.upsert({
    where: key,
    create: { job, period, scopeId: String(scopeId), status: 'running', attempts: 1, startedAt },
    update: { status: 'running', attempts: { increment: 1 }, startedAt, finishedAt: null, error: null },
  })
  try {
    const result = await fn()
    await prisma.jobRun.update({ where: key, data: { status: 'done', finishedAt: new Date() } })
    return { skipped: false, result }
  } catch (err) {
    await prisma.jobRun.update({ where: key, data: { status: 'failed', finishedAt: new Date(), error: errorText(err) } })
      .catch(e => console.error(`[JobRun] no se pudo registrar el error de ${job}/${scopeId}:`, e.message))
    throw err
  }
}

/** Alcances de un paso que fallaron y todavía tienen intentos. */
function countRetryableScopes(job, period, maxAttempts = MAX_ATTEMPTS) {
  return prisma.jobRun.count({
    where: { job, period, scopeId: { not: '' }, status: { in: ['failed', 'running'] }, attempts: { lt: maxAttempts } },
  })
}

/**
 * Corre un paso de la cadena. Lo registra como alcance '' y, si al terminar quedaron
 * alcances que fallaron con intentos disponibles, lo deja `failed` para que la
 * próxima corrida lo retome.
 */
async function runStep(job, period, fn) {
  return runScope(job, period, '', async () => {
    const result = await fn()
    const pending = await countRetryableScopes(job, period)
    if (pending > 0) throw new Error(`${pending} alcance(s) fallaron y se van a reintentar`)
    return result
  }, { maxAttempts: MAX_ATTEMPTS + 1 }) // el paso necesita una vuelta más que sus alcances
}

/**
 * Corre la cadena entera: cada paso aislado (un fallo no corta la cadena). Devuelve
 * un resumen `{ name: 'done' | 'skipped' | 'failed' }`.
 */
async function runChain(chain, { period = chainPeriod(), logger = console } = {}) {
  const summary = {}
  for (const [name, job] of chain) {
    const t0 = Date.now()
    try {
      const r = await runStep(name, period, job)
      summary[name] = r.skipped ? 'skipped' : 'done'
      logger.log(r.skipped
        ? `[MonthlyChain] · ${name} (ya ${r.reason === 'done' ? 'hecho' : 'sin intentos'})`
        : `[MonthlyChain] ✓ ${name} (${Math.round((Date.now() - t0) / 1000)}s)`)
    } catch (err) {
      summary[name] = 'failed'
      logger.error(`[MonthlyChain] ✗ ${name}: ${err.message}`)
    }
  }
  return summary
}

/** ¿Quedó algo de la cadena de `period` sin terminar (y con intentos)? */
async function chainHasPending(chain, period = chainPeriod()) {
  const rows = await prisma.jobRun.findMany({
    where: { period, scopeId: '', job: { in: chain.map(([n]) => n) } },
    select: { job: true, status: true, attempts: true },
  })
  const byJob = new Map(rows.map(r => [r.job, r]))
  return chain.some(([name]) => {
    const r = byJob.get(name)
    return !r || (r.status !== 'done' && r.attempts < MAX_ATTEMPTS + 1)
  })
}

module.exports = { MAX_ATTEMPTS, chainPeriod, runScope, runStep, runChain, chainHasPending, countRetryableScopes }
