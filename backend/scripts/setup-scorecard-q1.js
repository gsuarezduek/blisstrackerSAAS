/**
 * Deja el Scorecard (EOS → Datos) de un workspace como se definió para el Q1 2027:
 * suma las métricas nuevas y archiva las que salen (conservan su historial y se
 * restauran desde la app). "Personas con faltas" NO se archiva: es la de strikes vigentes.
 *
 * Idempotente: una métrica que ya existe (mismo autoKey, o mismo nombre y frecuencia si
 * es manual) no se duplica ni se modifica. Requiere la migración
 * 20261226210000_scorecard_metric_archived.
 *
 * Uso:
 *   railway run node scripts/setup-scorecard-q1.js          # DRY-RUN (no escribe)
 *   railway run node scripts/setup-scorecard-q1.js --apply  # aplica
 *   --workspace=<slug>                                      # default: bliss
 */
const prisma = require('../src/lib/prisma')
const { EOS_AUTO_METRICS } = require('../src/lib/eosAutoMetricCatalog')

const ADD = [
  { autoKey: 'atrasos',           goal: 0 },
  { autoKey: 'clientes_deuda_30', goal: 0 },
  { name: 'Cobranza: % cobrado del mes',   frequency: 'weekly',  unit: '%',  goal: null, lowerIsBetter: false },
  { name: 'Cumplimiento de objetivos (%)', frequency: 'weekly',  unit: '%',  goal: null, lowerIsBetter: false },
  { name: 'Errores detectados',            frequency: 'weekly',  unit: null, goal: null, lowerIsBetter: true },
  { name: 'Margen de ganancia (%)',        frequency: 'monthly', unit: '%',  goal: 15,   lowerIsBetter: false },
]

const ARCHIVE = [
  { autoKey: 'tardanzas' },
  { autoKey: 'ocupacion' },
  { autoKey: 'tareas_completadas' },
  { autoKey: 'delta_horas' },
  { name: 'Beneficio por Persona', frequency: 'monthly' },
  { name: 'Total inversión',       frequency: 'monthly' },
]

const norm = s => s.trim().toLowerCase()
const matches = spec => m => (spec.autoKey
  ? m.autoKey === spec.autoKey
  : !m.autoKey && m.frequency === spec.frequency && norm(m.name) === norm(spec.name))

/** @returns {Promise<{ added: string[], archived: string[], unchanged: string[], missing: string[] }>} */
async function setupScorecardQ1({ slug = 'bliss', apply = false, log = console.log } = {}) {
  const workspace = await prisma.workspace.findUnique({ where: { slug }, select: { id: true } })
  if (!workspace) throw new Error(`No existe el workspace "${slug}"`)
  const workspaceId = workspace.id
  const metrics = await prisma.scorecardMetric.findMany({ where: { workspaceId } })
  log(`${apply ? 'APLICANDO' : 'DRY-RUN'} — workspace ${slug}, ${metrics.length} métricas`)

  const result = { added: [], archived: [], unchanged: [], missing: [] }
  const writes = []
  let order = metrics.reduce((max, m) => Math.max(max, m.order), -1)

  for (const spec of ADD) {
    const cat = spec.autoKey ? EOS_AUTO_METRICS[spec.autoKey] : spec
    if (metrics.some(matches(spec))) { result.unchanged.push(cat.name); continue }
    result.added.push(cat.name)
    writes.push(prisma.scorecardMetric.create({
      data: {
        workspaceId, autoKey: spec.autoKey ?? null, name: cat.name, unit: cat.unit,
        frequency: cat.frequency, lowerIsBetter: cat.lowerIsBetter, goal: spec.goal, order: ++order,
      },
    }))
  }

  for (const spec of ARCHIVE) {
    const name = spec.autoKey ? EOS_AUTO_METRICS[spec.autoKey].name : spec.name
    const metric = metrics.find(matches(spec))
    if (!metric) { result.missing.push(name); continue }
    if (metric.archivedAt) { result.unchanged.push(name); continue }
    result.archived.push(name)
    writes.push(prisma.scorecardMetric.update({ where: { id: metric.id }, data: { archivedAt: new Date() } }))
  }

  // Los writes de Prisma son perezosos: sin $transaction no se ejecuta ninguno.
  if (apply && writes.length) await prisma.$transaction(writes)

  log(`Suma: ${result.added.join(' · ') || '—'}`)
  log(`Archiva: ${result.archived.join(' · ') || '—'}`)
  log(`Ya estaban así: ${result.unchanged.join(' · ') || '—'}`)
  if (result.missing.length) log(`No encontradas para archivar: ${result.missing.join(' · ')}`)
  if (!apply) log('Nada escrito. Correr con --apply para aplicar.')
  return result
}

module.exports = { setupScorecardQ1 }

if (require.main === module) {
  const slug = process.argv.find(a => a.startsWith('--workspace='))?.split('=')[1] || 'bliss'
  setupScorecardQ1({ slug, apply: process.argv.includes('--apply') })
    .catch(err => { console.error('ERROR', err.message); process.exitCode = 1 })
    .finally(() => prisma.$disconnect())
}
