// Aislamiento entre workspaces y proyectos privados por las rutas reales, contra
// Postgres real (auditoría 9.3). La suite normal lo prueba con Prisma mockeado, que
// devuelve lo que el test decide: acá es la consulta real la que tiene que filtrar.
const request = require('supertest')
const app = require('../../src/app')
const h = require('./helpers')
const { prisma } = h

beforeEach(() => h.resetDb())

async function twoAgencies() {
  const a = await h.workspace(); const b = await h.workspace()
  const ana = await h.member(a); const beto = await h.member(b)
  const projA = await h.project(a, { name: 'Cliente compartido' })
  const projB = await h.project(b, { name: 'Cliente compartido' })
  return { a, b, ana, beto, projA, projB }
}

describe('entre workspaces', () => {
  test('la lista de proyectos solo trae los del workspace', async () => {
    const { a, ana, projA } = await twoAgencies()
    const res = await request(app).get('/api/projects').set(h.as(ana, a))
    expect(res.status).toBe(200)
    expect(res.body.map(p => p.id)).toEqual([projA.id])
  })

  test('con el header de otro workspace, sin ser miembro: 403', async () => {
    const { b, ana } = await twoAgencies()
    const res = await request(app).get('/api/projects').set(h.as(ana, b))
    expect(res.status).toBe(403)
  })

  test('las tareas de un proyecto de otro workspace no se ven', async () => {
    const { a, ana, projB } = await twoAgencies()
    const res = await request(app).get(`/api/projects/${projB.id}/tasks`).set(h.as(ana, a))
    expect([403, 404]).toContain(res.status)
  })

  test('no se puede editar ni arrancar una tarea de otro workspace', async () => {
    const { a, b, ana, beto, projB } = await twoAgencies()
    const t = await h.task(b, beto, projB)
    const edit = await request(app).patch(`/api/tasks/${t.id}`).set(h.as(ana, a)).send({ description: 'pisada' })
    expect([403, 404]).toContain(edit.status)
    const start = await request(app).patch(`/api/tasks/${t.id}/start`).set(h.as(ana, a))
    expect([403, 404]).toContain(start.status)
    const fresh = await prisma.task.findUnique({ where: { id: t.id } })
    expect(fresh.description).toBe(t.description)
    expect(fresh.status).toBe('PENDING')
  })

  test('el buscador global no cruza workspaces', async () => {
    const { a, b, ana, beto, projA, projB } = await twoAgencies()
    const mine = await h.task(a, ana, projA, { description: 'Revisar presupuesto anual' })
    const theirs = await h.task(b, beto, projB, { description: 'Revisar presupuesto anual' })
    const res = await request(app).get('/api/search').query({ q: 'presupuesto' }).set(h.as(ana, a))
    expect(res.status).toBe(200)
    expect(res.body.tasks.map(t => t.id)).toEqual([mine.id])
    expect(res.body.tasks.map(t => t.id)).not.toContain(theirs.id)
  })
})

describe('proyectos privados', () => {
  async function privateSetup() {
    const ws = await h.workspace()
    const owner = await h.member(ws)
    const outsider = await h.member(ws)
    const priv = await h.project(ws, { name: 'Secreto', isPrivate: true })
    const pub = await h.project(ws, { name: 'Abierto' })
    await prisma.projectMember.create({ data: { projectId: priv.id, userId: owner.id } })
    return { ws, owner, outsider, priv, pub }
  }

  // Por diseño la lista muestra el NOMBRE de un privado a todo el workspace (ver
  // docs/claude/proyectos.md), pero sin nada más: `locked`, sin conteos ni detalle.
  test('quien no es del equipo lo ve solo como nombre bloqueado; quien es, completo', async () => {
    const { ws, owner, outsider, priv } = await privateSetup()
    await h.task(ws, owner, priv, { description: 'Plan confidencial' })
    const out = await request(app).get('/api/projects').set(h.as(outsider, ws))
    const lockedRow = out.body.find(p => p.id === priv.id)
    expect(lockedRow).toMatchObject({ name: 'Secreto', locked: true, taskCounts: null })
    expect(JSON.stringify(lockedRow)).not.toContain('Plan confidencial')
    const inn = await request(app).get('/api/projects').set(h.as(owner, ws))
    expect(inn.body.find(p => p.id === priv.id)).toMatchObject({ locked: false })
  })

  test('quien no es del equipo no ve sus tareas ni las encuentra en el buscador', async () => {
    const { ws, owner, outsider, priv } = await privateSetup()
    await h.task(ws, owner, priv, { description: 'Plan confidencial' })
    const tasks = await request(app).get(`/api/projects/${priv.id}/tasks`).set(h.as(outsider, ws))
    expect([403, 404]).toContain(tasks.status)
    const search = await request(app).get('/api/search').query({ q: 'confidencial' }).set(h.as(outsider, ws))
    expect(JSON.stringify(search.body)).not.toContain('Plan confidencial')
  })
})
