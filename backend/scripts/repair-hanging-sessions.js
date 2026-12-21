/**
 * Auditoría 5.2 — cerrar las sesiones de trabajo colgadas.
 *
 * Una sesión (`TaskSession`) abierta en una tarea que NO está en curso es un
 * resto de los caminos que completaban o pausaban sin cerrarla (Contenido,
 * Ventas, desactivar un miembro: arreglados en la 5.1). Desde el 1/12/2026 una
 * sesión abierta de una tarea que no está en curso cuenta 0, así que estas
 * sesiones esconden trabajo real. Se cierran donde terminó el trabajo:
 *   - tarea COMPLETED          → fin = completedAt
 *   - tarea PAUSED / BLOCKED   → fin = pausedAt
 *   - otra (PENDING, o sin esa fecha) → fin = inicio (dura 0: no hay de dónde sacar el fin)
 * Nunca antes del inicio de la sesión. Las tareas IN_PROGRESS no se tocan.
 *
 * Idempotente: solo toca sesiones con `endedAt` null; correrlo dos veces no
 * cambia nada la segunda. No marca `autoClosed` (no se le pregunta a nadie).
 * Lo completado antes del 1/12/2026 sigue con la fórmula vieja: cerrar su sesión
 * no cambia sus minutos (meses cerrados intactos).
 *
 * Uso (primero contra una copia de la base, nunca directo contra producción):
 *   DATABASE_URL=postgresql://... node scripts/repair-hanging-sessions.js          # simulación
 *   DATABASE_URL=postgresql://... node scripts/repair-hanging-sessions.js --apply  # escribe
 */
const prisma = require('../src/lib/prisma')

// Fin que le corresponde a cada sesión colgada (SQL compartido por la simulación y el arreglo).
const HANGING = `
  SELECT s.id, s."taskId", s."startedAt", t.status::text AS status, t."completedAt",
         GREATEST(s."startedAt", CASE
           WHEN t.status = 'COMPLETED' AND t."completedAt" IS NOT NULL THEN t."completedAt"
           WHEN t.status IN ('PAUSED', 'BLOCKED') AND t."pausedAt" IS NOT NULL THEN t."pausedAt"
           ELSE s."startedAt"
         END) AS "newEnd"
  FROM "TaskSession" s
  JOIN "Task" t ON t.id = s."taskId"
  WHERE s."endedAt" IS NULL AND t.status <> 'IN_PROGRESS'
`

const SESSION_RULE_FROM = new Date('2026-12-01T03:00:00.000Z')

/** Resumen por estado de la tarea: cuántas sesiones y cuántos minutos suma el cierre. */
function summarize(rows) {
  const by = {}
  for (const r of rows) {
    const k = r.status
    by[k] ??= { sesiones: 0, minutos: 0, minutosQueCambianMetricas: 0 }
    const mins = Math.max(0, Math.round((new Date(r.newEnd) - new Date(r.startedAt)) / 60000))
    by[k].sesiones++
    by[k].minutos += mins
    // Solo cambia lo que se mide con la regla de sesiones: completado desde el
    // 1/12/2026 o todavía sin completar. Tope de 10 h por sesión, como en las métricas.
    if (!r.completedAt || new Date(r.completedAt) >= SESSION_RULE_FROM) by[k].minutosQueCambianMetricas += Math.min(mins, 600)
  }
  return by
}

async function main() {
  const apply = process.argv.includes('--apply')
  const host = (() => { try { return new URL(process.env.DATABASE_URL).host } catch { return '?' } })()
  console.log(`Base: ${host} — ${apply ? 'APLICANDO' : 'simulación (nada se escribe; --apply para escribir)'}`)

  const rows = await prisma.$queryRawUnsafe(HANGING)
  console.table(summarize(rows))
  console.log(`Total: ${rows.length} sesión(es) colgada(s).`)
  if (!apply || rows.length === 0) return

  const updated = await prisma.$executeRawUnsafe(`
    UPDATE "TaskSession" s SET "endedAt" = h."newEnd"
    FROM (${HANGING}) h
    WHERE s.id = h.id AND s."endedAt" IS NULL
  `)
  console.log(`Cerradas: ${updated}.`)
}

if (require.main === module) {
  main().catch(err => { console.error(err); process.exitCode = 1 }).finally(() => prisma.$disconnect())
}

module.exports = { summarize, HANGING }
