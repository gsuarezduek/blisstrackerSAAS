// Lo que solo una base real puede probar (auditoría 9.3): índices parciales, carreras
// entre pedidos simultáneos, el `omit` global de secretos y la búsqueda sin tildes
// con ILIKE de verdad. La suite normal mockea Prisma y no ve nada de esto.
const h = require('./helpers')
const { prisma } = h

beforeEach(() => h.resetDb())

describe('una sola tarea humana en curso por persona (one_active_task_per_user)', () => {
  test('la base rechaza una segunda tarea IN_PROGRESS de la misma persona', async () => {
    const ws = await h.workspace(); const u = await h.member(ws); const p = await h.project(ws)
    await h.task(ws, u, p, { status: 'IN_PROGRESS' })
    await expect(h.task(ws, u, p, { status: 'IN_PROGRESS' })).rejects.toMatchObject({ code: 'P2002' })
  })

  test('una tarea de agente no ocupa el lugar de la persona, y otra persona no choca', async () => {
    const ws = await h.workspace(); const u = await h.member(ws); const otra = await h.member(ws); const p = await h.project(ws)
    await h.task(ws, u, p, { status: 'IN_PROGRESS' })
    await expect(h.task(ws, u, p, { status: 'IN_PROGRESS', isAgentTask: true })).resolves.toBeTruthy()
    await expect(h.task(ws, otra, p, { status: 'IN_PROGRESS' })).resolves.toBeTruthy()
  })

  test('por la API: arrancar una segunda tarea con otra en curso da 409', async () => {
    const request = require('supertest'); const app = require('../../src/app')
    const ws = await h.workspace(); const u = await h.member(ws); const p = await h.project(ws)
    const a = await h.task(ws, u, p); const b = await h.task(ws, u, p)
    expect((await request(app).patch(`/api/tasks/${a.id}/start`).set(h.as(u, ws))).status).toBe(200)
    const res = await request(app).patch(`/api/tasks/${b.id}/start`).set(h.as(u, ws))
    expect(res.status).toBe(409)
    expect(await prisma.task.count({ where: { userId: u.id, status: 'IN_PROGRESS' } })).toBe(1)
  })
})

test('una sola sesión abierta por tarea (one_open_session_per_task)', async () => {
  const ws = await h.workspace(); const u = await h.member(ws); const p = await h.project(ws)
  const t = await h.task(ws, u, p)
  await prisma.taskSession.create({ data: { taskId: t.id, startedAt: new Date() } })
  await expect(prisma.taskSession.create({ data: { taskId: t.id, startedAt: new Date() } })).rejects.toMatchObject({ code: 'P2002' })
  // Cerrada la primera, se puede abrir otra.
  await prisma.taskSession.updateMany({ where: { taskId: t.id }, data: { endedAt: new Date() } })
  await expect(prisma.taskSession.create({ data: { taskId: t.id, startedAt: new Date() } })).resolves.toBeTruthy()
})

test('horas: los minutos salen de las sesiones guardadas (taskMins + SESSIONS_SELECT)', async () => {
  const { taskMins, SESSIONS_SELECT } = require('../../src/lib/timeMetrics')
  const ws = await h.workspace(); const u = await h.member(ws); const p = await h.project(ws)
  const t = await h.task(ws, u, p, { status: 'COMPLETED', startedAt: new Date('2026-12-20T12:00:00Z'), completedAt: new Date('2026-12-20T18:00:00Z') })
  await prisma.taskSession.createMany({ data: [
    { taskId: t.id, startedAt: new Date('2026-12-20T12:00:00Z'), endedAt: new Date('2026-12-20T12:30:00Z') },
    { taskId: t.id, startedAt: new Date('2026-12-20T17:00:00Z'), endedAt: new Date('2026-12-20T17:15:00Z') },
  ] })
  const row = await prisma.task.findUnique({ where: { id: t.id }, select: { status: true, startedAt: true, completedAt: true, pausedMinutes: true, minutesOverride: true, sessions: SESSIONS_SELECT } })
  // 30 + 15, no las 6 horas entre el inicio y el fin.
  expect(taskMins(row)).toBe(45)
})

describe('Stripe: cada evento se procesa una sola vez', () => {
  const { _test: { claimEvent, markProcessed } } = require('../../src/webhooks/stripe.webhook')

  test('cinco entregas simultáneas del mismo evento: una lo toma, las demás esperan', async () => {
    const event = { id: 'evt_test_1', type: 'invoice.payment_succeeded' }
    const results = await Promise.all(Array.from({ length: 5 }, () => claimEvent(event)))
    expect(results.filter(r => r === 'claimed')).toHaveLength(1)
    expect(results.filter(r => r === 'busy')).toHaveLength(4)
    await markProcessed(event.id)
    expect(await claimEvent(event)).toBe('done')
  })
})

describe('facturas: la clave de idempotencia evita duplicados', () => {
  const { _test: { reserveEmission } } = require('../../src/controllers/finanzas/invoices.controller')

  async function invoiceData(ws, key) {
    const cat = await prisma.financeCategory.create({ data: { workspaceId: ws.id, name: `Ventas ${key}`, type: 'income' } })
    const item = await prisma.financeItem.create({ data: { workspaceId: ws.id, name: `Cliente ${key}`, categoryId: cat.id } })
    return {
      workspaceId: ws.id, itemId: item.id, issueDate: new Date('2026-12-20T12:00:00Z'), dueDate: new Date('2026-12-30T12:00:00Z'),
      concept: 'Fee', amount: '1000', arcaStatus: 'indeterminate', arcaIdempotencyKey: key,
    }
  }

  test('cinco emisiones simultáneas con la misma clave dejan una sola factura', async () => {
    const ws = await h.workspace()
    const key = '11111111-1111-4111-8111-111111111111'
    const data = await invoiceData(ws, key)
    const results = await Promise.all(Array.from({ length: 5 }, () => reserveEmission(ws.id, key, data)))
    expect(await prisma.financeInvoice.count({ where: { arcaIdempotencyKey: key } })).toBe(1)
    const ids = new Set(results.map(r => (r.invoice || r.replay).id))
    expect(ids.size).toBe(1)
    expect(results.filter(r => r.invoice)).toHaveLength(1)
  })

  test('una clave usada en otro workspace no revela esa factura (409)', async () => {
    const a = await h.workspace(); const b = await h.workspace()
    const key = '22222222-2222-4222-8222-222222222222'
    await reserveEmission(a.id, key, await invoiceData(a, key))
    await expect(reserveEmission(b.id, key, await invoiceData(b, key))).rejects.toMatchObject({ status: 409 })
  })
})

test('Prisma nunca trae la contraseña ni el secreto TOTP salvo que se pidan (omit global)', async () => {
  const { WITH_SECRETS } = require('../../src/lib/userSecrets')
  const u = await h.user({ password: 'hash-secreto', totpSecret: 'enc-secreto' })
  const plain = await prisma.user.findUnique({ where: { id: u.id } })
  expect(plain).not.toHaveProperty('password')
  expect(plain).not.toHaveProperty('totpSecret')
  const withSecrets = await prisma.user.findUnique({ where: { id: u.id }, omit: WITH_SECRETS })
  expect(withSecrets.password).toBe('hash-secreto')
})

describe('búsqueda sin tildes contra ILIKE real (lib/textSearch.js)', () => {
  const { buildTextSearchFilters } = require('../../src/lib/textSearch')
  const find = async (ws, q) => (await prisma.project.findMany({
    where: { workspaceId: ws.id, AND: buildTextSearchFilters(q, 'name') }, select: { name: true },
  })).map(p => p.name).sort()

  test('sin tildes encuentra con tildes, y las palabras van en cualquier orden', async () => {
    const ws = await h.workspace()
    for (const name of ['Estudio Pérez', 'Diseño web', 'Posteos de noviembre', 'Otra cosa']) await h.project(ws, { name })
    expect(await find(ws, 'perez')).toEqual(['Estudio Pérez'])
    expect(await find(ws, 'diseno')).toEqual(['Diseño web'])
    expect(await find(ws, 'noviembre posteos')).toEqual(['Posteos de noviembre'])
    expect(await find(ws, 'PEREZ estudio')).toEqual(['Estudio Pérez'])
  })
})

test('JobRun: un alcance hecho no se vuelve a correr (clave única real)', async () => {
  const { runScope } = require('../../src/lib/jobRuns')
  const fn = jest.fn(async () => 'ok')
  expect(await runScope('Paso', '2026-11', '7', fn)).toEqual({ skipped: false, result: 'ok' })
  expect(await runScope('Paso', '2026-11', '7', fn)).toEqual({ skipped: true, reason: 'done' })
  expect(fn).toHaveBeenCalledTimes(1)
  expect(await prisma.jobRun.count()).toBe(1)
})
