// Datos mínimos para la suite contra Postgres real. Cada archivo arranca con la base
// vacía (`resetDb` en su beforeEach) y siembra solo lo que necesita.
const jwt = require('jsonwebtoken')
const prisma = require('../../src/lib/prisma')

async function resetDb() {
  const tables = await prisma.$queryRaw`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`
  if (tables.length === 0) return
  const list = tables.map(t => `"public"."${t.tablename}"`).join(', ')
  await prisma.$executeRawUnsafe(`TRUNCATE ${list} RESTART IDENTITY CASCADE`)
}

let seq = 0
const next = () => ++seq

function workspace(data = {}) {
  const n = next()
  return prisma.workspace.create({ data: { name: `Agencia ${n}`, slug: `agencia-${n}`, status: 'active', ...data } })
}

function user(data = {}) {
  const n = next()
  return prisma.user.create({ data: { name: `Persona ${n}`, email: `persona${n}@test.local`, password: 'x', ...data } })
}

/** Usuario + membresía activa. */
async function member(ws, { role = 'member', ...userData } = {}) {
  const u = await user(userData)
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: u.id, role, active: true } })
  return u
}

function project(ws, data = {}) {
  return prisma.project.create({ data: { workspaceId: ws.id, name: `Proyecto ${next()}`, ...data } })
}

async function task(ws, u, proj, data = {}) {
  const date = data.date || '2026-12-26'
  delete data.date
  const workDay = await prisma.workDay.upsert({
    where: { userId_workspaceId_date: { userId: u.id, workspaceId: ws.id, date } },
    create: { userId: u.id, workspaceId: ws.id, date },
    update: {},
  })
  return prisma.task.create({
    data: { workDayId: workDay.id, userId: u.id, createdById: u.id, projectId: proj.id, description: `Tarea ${next()}`, ...data },
  })
}

/** Token de sesión como el que emite el login (sin `purpose`). */
function token(u, ws, role = 'member') {
  return jwt.sign(
    { userId: u.id, workspaceId: ws.id, role, isSuperAdmin: false, name: u.name, email: u.email },
    process.env.JWT_SECRET, { expiresIn: '1h' },
  )
}

/** Headers de un pedido autenticado en un workspace. */
const as = (u, ws, role) => ({ Authorization: `Bearer ${token(u, ws, role)}`, 'X-Workspace': ws.slug })

module.exports = { prisma, resetDb, workspace, user, member, project, task, token, as }
