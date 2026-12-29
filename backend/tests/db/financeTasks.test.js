// Pendientes de Finanzas, regla "Cobrar…" (facturas vencidas por cliente). Va contra
// Postgres real porque el primer bug era de SQL: `arcaStatus <> 'rejected'` no es
// verdadero cuando arcaStatus es NULL, y un Prisma mockeado no lo ve.
const h = require('./helpers')
const { prisma } = h
const { getOpenTasks } = require('../../src/controllers/finanzas/tasks.controller')

const DAY = 24 * 60 * 60 * 1000
/** Mediodía UTC de hoy ± n días: así se guardan las fechas de una factura. */
function day(n) {
  const d = new Date()
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12) + n * DAY)
}

let ws, admin, category
beforeEach(async () => {
  await h.resetDb()
  ws = await h.workspace()
  admin = await h.member(ws, { role: 'admin' })
  category = await prisma.financeCategory.create({ data: { workspaceId: ws.id, name: 'Ventas', type: 'income' } })
})

const customer = (name) => prisma.financeItem.create({ data: { workspaceId: ws.id, name, categoryId: category.id, tracksAccount: true } })
const invoice = (item, number, data = {}) => prisma.financeInvoice.create({
  data: { workspaceId: ws.id, itemId: item.id, number, concept: 'Fee', amount: '1000', issueDate: day(-60), dueDate: day(-30), createdAt: day(-60), ...data },
})
const openTitles = async () => (await getOpenTasks(ws.id)).map(t => t.title).sort()
const row = (item) => prisma.financeTask.findFirst({ where: { workspaceId: ws.id, origin: 'invoice', originId: item.id } })
/** "Hecho" a mano hace `daysAgo` días. */
const markDone = async (item, daysAgo) => prisma.financeTask.update({
  where: { id: (await row(item)).id }, data: { status: 'done', doneAt: day(-daysAgo), doneById: admin.id },
})
const remove = (inv) => prisma.financeInvoice.update({ where: { id: inv.id }, data: { deletedAt: new Date() } })

describe('qué facturas vencidas generan "Cobrar…"', () => {
  test('una informativa (sin arcaStatus) genera la tarea igual que una de ARCA', async () => {
    await invoice(await customer('Informativa'), 'INF-1')
    await invoice(await customer('Arca'), 'A-1', { arcaStatus: 'authorized' })
    expect(await openTitles()).toEqual(['Cobrar A-1 a Arca', 'Cobrar INF-1 a Informativa'])
  })

  test('se agrupan por cliente, sumando las informativas y las de ARCA', async () => {
    const c = await customer('Mixto')
    await invoice(c, 'INF-1'); await invoice(c, 'A-1', { arcaStatus: 'authorized', amount: '500' })
    const tasks = await getOpenTasks(ws.id)
    expect(tasks.map(t => t.title)).toEqual(['Cobrar 2 facturas a Mixto'])
    expect(Number(tasks[0].amount)).toBe(1500)
  })

  test('rechazada por ARCA, sin vencer, anulada por NC o borrada: ninguna genera la tarea', async () => {
    await invoice(await customer('Rechazada'), 'R-1', { arcaStatus: 'rejected' })
    await invoice(await customer('Vence hoy'), 'H-1', { dueDate: day(0) })
    const c = await customer('Anulada')
    const original = await invoice(c, 'N-1', { arcaStatus: 'authorized' })
    await invoice(c, 'NC-1', { kind: 'credit_note', arcaStatus: 'authorized', relatedInvoiceId: original.id })
    await remove(await invoice(await customer('Borrada'), 'B-1'))
    expect(await openTitles()).toEqual([])
  })
})

describe('una tarea "Cobrar…" ya cerrada', () => {
  test('se cerró sola al saldarse: vuelve a abrirse con la próxima factura vencida', async () => {
    const c = await customer('Recurrente')
    const first = await invoice(c, 'F-1')
    await getOpenTasks(ws.id)
    await remove(first) // deja de deberse
    expect(await openTitles()).toEqual([])
    expect(await row(c)).toMatchObject({ status: 'done', doneById: null })

    await invoice(c, 'F-2', { dueDate: day(-1) })
    expect(await openTitles()).toEqual(['Cobrar F-2 a Recurrente'])
    // Es la misma fila reabierta, limpia: no se acumulan tareas del mismo cliente.
    expect(await prisma.financeTask.count({ where: { originId: c.id } })).toBe(1)
    expect(await row(c)).toMatchObject({ status: 'open', doneAt: null, doneById: null, postponedUntil: null })
  })

  test('"Hecho" a mano con la misma factura impaga: no insiste', async () => {
    const c = await customer('Resuelto')
    await invoice(c, 'F-1')
    await getOpenTasks(ws.id)
    await markDone(c, 5)
    expect(await openTitles()).toEqual([])
    expect(await openTitles()).toEqual([])
    expect(await row(c)).toMatchObject({ status: 'done', doneById: admin.id })
  })

  test('"Hecho" a mano y después vence otra factura: vuelve a abrirse', async () => {
    const c = await customer('Otra más')
    await invoice(c, 'F-1')
    await getOpenTasks(ws.id)
    await markDone(c, 5)
    await invoice(c, 'F-2', { dueDate: day(-2) })
    expect(await openTitles()).toEqual(['Cobrar 2 facturas a Otra más'])
  })

  test('"Hecho" a mano y después se carga una factura que ya estaba vencida: vuelve a abrirse', async () => {
    const c = await customer('Atrasada')
    await invoice(c, 'F-1')
    await getOpenTasks(ws.id)
    await markDone(c, 5)
    await invoice(c, 'F-2', { dueDate: day(-20), createdAt: day(-1) })
    expect(await openTitles()).toEqual(['Cobrar 2 facturas a Atrasada'])
  })

  test('pospuesta: una factura nueva no la adelanta', async () => {
    const c = await customer('Pospuesto')
    await invoice(c, 'F-1')
    await getOpenTasks(ws.id)
    await prisma.financeTask.update({ where: { id: (await row(c)).id }, data: { status: 'postponed', postponedUntil: day(7) } })
    await invoice(c, 'F-2', { dueDate: day(-1) })
    expect(await openTitles()).toEqual([])
    expect(await row(c)).toMatchObject({ status: 'postponed', title: 'Cobrar 2 facturas a Pospuesto' })
  })
})

describe('responsable y tarea del dashboard al reabrirse', () => {
  async function reopenedWith(taskStatus) {
    const c = await customer('Con responsable')
    const first = await invoice(c, 'F-1')
    await getOpenTasks(ws.id)
    const dash = await h.task(ws, admin, await h.project(ws), { status: taskStatus })
    await prisma.financeTask.update({ where: { id: (await row(c)).id }, data: { responsibleId: admin.id, taskId: dash.id } })
    await remove(first)
    await getOpenTasks(ws.id) // se cierra sola
    await invoice(c, 'F-2', { dueDate: day(-1) })
    await getOpenTasks(ws.id) // se reabre
    return { task: await row(c), dash }
  }

  test('con la del dashboard terminada, arranca sin responsable y sin quedar atada a esa tarea', async () => {
    const { task } = await reopenedWith('COMPLETED')
    expect(task).toMatchObject({ status: 'open', responsibleId: null, taskId: null })
  })

  test('con la del dashboard sin terminar, la persona la sigue teniendo a cargo', async () => {
    const { task, dash } = await reopenedWith('PENDING')
    expect(task).toMatchObject({ status: 'open', responsibleId: admin.id, taskId: dash.id })
  })
})

test('otra regla no cambia: un cheque rechazado dado por resuelto no vuelve', async () => {
  const c = await customer('Cheque')
  const account = await prisma.financeAccount.create({ data: { workspaceId: ws.id, name: 'Banco', type: 'bank', currency: 'ARS' } })
  const movement = await prisma.financeMovement.create({
    data: { workspaceId: ws.id, type: 'income', date: day(-10), accountId: account.id, itemId: c.id, categoryId: category.id, amount: '1000' },
  })
  const check = await prisma.financeCheck.create({
    data: { workspaceId: ws.id, movementId: movement.id, number: '123', status: 'rejected', rejectedAt: day(-5), estimatedCollectionDate: day(-6) },
  })
  expect(await openTitles()).toEqual(['Resolver cheque rechazado de Cheque'])
  await prisma.financeTask.updateMany({ where: { origin: 'check_rejected', originId: check.id }, data: { status: 'done', doneAt: day(0), doneById: null } })
  expect(await openTitles()).toEqual([])
})
