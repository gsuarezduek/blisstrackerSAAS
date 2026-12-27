#!/usr/bin/env node
/**
 * Aplica los índices parciales (`CREATE UNIQUE INDEX … WHERE …`) que viven SOLO en el
 * SQL de las migraciones: Prisma no los puede expresar en schema.prisma, así que
 * una base armada con `prisma db push` no los tiene.
 *
 * Por qué existe: la cadena de migraciones no se puede correr desde una base vacía
 * (hay ~100 carpetas sin prefijo de fecha que Prisma aplica al final, en orden
 * alfabético). Las bases que se arman de cero —la de tests contra Postgres real
 * (`tests/db/`) y la local de desarrollo— salen de `db push` + este script.
 * Sin él falta, por ejemplo, `one_active_task_per_user`: la regla de una sola tarea
 * en curso por persona no se cumpliría en esa base.
 *
 * Lee las migraciones en el mismo orden que Prisma (lexicográfico) y se queda con
 * el estado FINAL de cada índice: la última definición con WHERE gana, y uno que
 * después se borró o se redefinió sin WHERE no se aplica. Idempotente: borra y
 * vuelve a crear cada índice.
 *
 * Uso: `node scripts/apply-partial-indexes.js` (usa DATABASE_URL), o `--dry-run`
 * para ver qué aplicaría.
 */
const fs = require('fs')
const path = require('path')

const MIGRATIONS_DIR = path.join(__dirname, '..', 'prisma', 'migrations')

function statements(sql) {
  return sql
    .replace(/--[^\n]*/g, '')
    .split(/;\s*(?:\n|$)/)
    .map(s => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

/** [{ name, sql, migration }] en orden de aplicación. */
function finalPartialIndexes(dir = MIGRATIONS_DIR) {
  const migrations = fs.readdirSync(dir)
    .filter(d => fs.existsSync(path.join(dir, d, 'migration.sql')))
    .sort()
  const indexes = new Map()
  for (const migration of migrations) {
    for (const st of statements(fs.readFileSync(path.join(dir, migration, 'migration.sql'), 'utf8'))) {
      let m
      if ((m = st.match(/^CREATE (?:UNIQUE )?INDEX (?:CONCURRENTLY )?(?:IF NOT EXISTS )?"?(\w+)"?/i))) {
        if (/\bWHERE\b/i.test(st)) indexes.set(m[1], { name: m[1], sql: st, migration })
        else indexes.delete(m[1])
      } else if ((m = st.match(/^DROP INDEX (?:CONCURRENTLY )?(?:IF EXISTS )?"?(\w+)"?/i))) {
        indexes.delete(m[1])
      }
    }
  }
  return [...indexes.values()]
}

async function applyPartialIndexes(prisma, { logger = console } = {}) {
  const list = finalPartialIndexes()
  for (const idx of list) {
    await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS "${idx.name}"`)
    await prisma.$executeRawUnsafe(idx.sql)
    logger.log(`[partial-indexes] ${idx.name} (${idx.migration})`)
  }
  return list
}

module.exports = { finalPartialIndexes, applyPartialIndexes }

if (require.main === module) {
  if (process.argv.includes('--dry-run')) {
    for (const idx of finalPartialIndexes()) console.log(`${idx.name}  ←  ${idx.migration}\n  ${idx.sql}`)
    process.exit(0)
  }
  require('dotenv').config()
  const { PrismaClient } = require('@prisma/client')
  const prisma = new PrismaClient()
  applyPartialIndexes(prisma)
    .then(list => console.log(`${list.length} índice(s) parcial(es) aplicados.`))
    .catch(err => { console.error(err.message); process.exitCode = 1 })
    .finally(() => prisma.$disconnect())
}
