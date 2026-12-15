// Borrado automático de workspaces por inactividad (services/inactiveWorkspaces.service.js).
// Lo que importa: qué cuenta como "inactivo desde", quién queda exento, que el barrido
// marque/avise/levante marcas sin mandar mails de más, y que la verificación final
// frene el borrado ante cualquier cambio desde la marca.
jest.mock('../../src/lib/prisma', () => ({
  workspace:                { findMany: jest.fn(), findUnique: jest.fn() },
  workspaceMember:          { findMany: jest.fn() },
  workspaceDeletionRequest: { upsert: jest.fn(), update: jest.fn(), updateMany: jest.fn(), findMany: jest.fn() },
  userLogin:                { groupBy: jest.fn(), findFirst: jest.fn() },
}))
jest.mock('../../src/lib/platformSettings', () => ({ getSettings: jest.fn() }))
jest.mock('../../src/services/email.service', () => ({
  sendInactivityDeletionWarning: jest.fn().mockResolvedValue(),
  sendPlatformNotification: jest.fn(),
  platformCard: jest.fn(() => ''),
}))

const prisma = require('../../src/lib/prisma')
const { getSettings } = require('../../src/lib/platformSettings')
const email = require('../../src/services/email.service')
const svc = require('../../src/services/inactiveWorkspaces.service')

const DAY = 24 * 60 * 60 * 1000
const NOW = new Date('2026-12-05T13:00:00Z')
const ago = d => new Date(NOW.getTime() - d * DAY)
const ahead = d => new Date(NOW.getTime() + d * DAY)

const ws = (extra = {}) => ({
  id: 1, name: 'Acme', slug: 'acme', createdAt: ago(400),
  billingExempt: false, inactivityDeletionExempt: false, subscription: null, deletionRequest: null,
  ...extra,
})

function settings(over = {}) {
  getSettings.mockResolvedValue({
    inactivityDeletionEnabled: true, inactivityDeletionDays: 60, inactivityDeletionGraceDays: 30,
    loginHistoryRetentionDays: 180, ...over,
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  settings()
  prisma.workspaceMember.findMany.mockResolvedValue([{ user: { email: 'owner@acme.com' } }])
  prisma.workspaceDeletionRequest.updateMany.mockResolvedValue({ count: 1 })
  prisma.userLogin.groupBy.mockResolvedValue([])
})

describe('inactivityState', () => {
  it('cuenta desde el último ingreso, o desde la creación si nadie entró nunca', () => {
    expect(svc.inactivityState({ workspace: ws(), lastLoginAt: ago(10), days: 60, now: NOW }))
      .toMatchObject({ inactiveDays: 10, eligible: false })
    expect(svc.inactivityState({ workspace: ws(), lastLoginAt: ago(61), days: 60, now: NOW }))
      .toMatchObject({ inactiveDays: 61, eligible: true })
    expect(svc.inactivityState({ workspace: ws({ createdAt: ago(20) }), lastLoginAt: null, days: 60, now: NOW }))
      .toMatchObject({ inactiveDays: 20, eligible: false })
  })

  it('quitar una marca a mano reinicia el reloj', () => {
    const w = ws({ deletionRequest: { reason: 'inactivity', cancelledAt: ago(5), scheduledAt: ahead(25), requestedAt: ago(5) } })
    expect(svc.inactivityState({ workspace: w, lastLoginAt: ago(100), days: 60, now: NOW }))
      .toMatchObject({ inactiveDays: 5, eligible: false, pending: null })
  })

  it('nunca marca exentos de billing, los que pagan ni los excluidos a mano', () => {
    const state = w => svc.inactivityState({ workspace: w, lastLoginAt: null, days: 60, now: NOW })
    expect(state(ws({ billingExempt: true }))).toMatchObject({ exempt: 'billing', eligible: false })
    expect(state(ws({ inactivityDeletionExempt: true }))).toMatchObject({ exempt: 'manual', eligible: false })
    expect(state(ws({ subscription: { stripeSubId: 'sub_1', status: 'past_due' } }))).toMatchObject({ exempt: 'paid', eligible: false })
    // Una suscripción cancelada ya no protege.
    expect(state(ws({ subscription: { stripeSubId: 'sub_1', status: 'cancelled' } }))).toMatchObject({ exempt: null, eligible: true })
    // Tampoco una que terminó con el nombre de Stripe (la guarda así subscription.updated).
    expect(state(ws({ subscription: { stripeSubId: 'sub_1', status: 'canceled' } }))).toMatchObject({ exempt: null, eligible: true })
    expect(state(ws({ subscription: { stripeSubId: 'sub_1', status: 'incomplete_expired' } }))).toMatchObject({ exempt: null, eligible: true })
  })

  it('no vuelve a marcar uno que ya tiene una solicitud viva', () => {
    const w = ws({ deletionRequest: { reason: 'owner', cancelledAt: null, scheduledAt: ahead(1) } })
    expect(svc.inactivityState({ workspace: w, lastLoginAt: null, days: 60, now: NOW }))
      .toMatchObject({ eligible: false, pending: { reason: 'owner' } })
  })
})

describe('runInactivitySweep', () => {
  const run = () => svc.runInactivitySweep({ now: NOW, delayMs: 0 })

  it('apagado: no marca y cancela las marcas pendientes', async () => {
    settings({ inactivityDeletionEnabled: false })
    const r = await run()
    expect(r.skipped).toBe('disabled')
    expect(prisma.workspace.findMany).not.toHaveBeenCalled()
    expect(prisma.workspaceDeletionRequest.updateMany).toHaveBeenCalledWith({
      where: { reason: 'inactivity', cancelledAt: null }, data: { cancelledAt: NOW },
    })
  })

  it('no corre si la retención de logins es menor que el umbral', async () => {
    settings({ loginHistoryRetentionDays: 45 })
    expect((await run()).skipped).toBe('retention')
    expect(prisma.workspace.findMany).not.toHaveBeenCalled()
    expect(prisma.workspaceDeletionRequest.upsert).not.toHaveBeenCalled()
  })

  it('marca un inactivo con la fecha de gracia y avisa al owner', async () => {
    prisma.workspace.findMany.mockResolvedValue([ws()])
    prisma.userLogin.groupBy.mockResolvedValue([{ workspaceId: 1, _max: { loginAt: ago(70) } }])
    const r = await run()
    expect(r.marked).toBe(1)
    const { create } = prisma.workspaceDeletionRequest.upsert.mock.calls[0][0]
    expect(create).toMatchObject({ workspaceId: 1, reason: 'inactivity', requestedById: null, requestedAt: NOW, scheduledAt: ahead(30) })
    expect(create.reminder7SentAt).toBeNull()
    expect(email.sendInactivityDeletionWarning).toHaveBeenCalledWith(expect.objectContaining({
      emails: ['owner@acme.com'], stage: 'marked', scheduledAt: ahead(30),
    }))
    expect(email.sendPlatformNotification).toHaveBeenCalledTimes(1)
  })

  it('no toca a los activos ni a los exentos', async () => {
    prisma.workspace.findMany.mockResolvedValue([ws(), ws({ id: 2, billingExempt: true })])
    prisma.userLogin.groupBy.mockResolvedValue([{ workspaceId: 1, _max: { loginAt: ago(3) } }])
    const r = await run()
    expect(r.marked).toBe(0)
    expect(prisma.workspaceDeletionRequest.upsert).not.toHaveBeenCalled()
    expect(email.sendInactivityDeletionWarning).not.toHaveBeenCalled()
    expect(email.sendPlatformNotification).not.toHaveBeenCalled()
  })

  const marked = (scheduledInDays, extra = {}) => ws({
    deletionRequest: {
      reason: 'inactivity', cancelledAt: null, requestedAt: ago(30 - scheduledInDays),
      scheduledAt: ahead(scheduledInDays), reminder7SentAt: null, reminder1SentAt: null, ...extra,
    },
  })

  it('manda el aviso de 7 días una sola vez', async () => {
    prisma.workspace.findMany.mockResolvedValue([marked(7)])
    expect((await run()).reminders).toBe(1)
    expect(prisma.workspaceDeletionRequest.update).toHaveBeenCalledWith({ where: { workspaceId: 1 }, data: { reminder7SentAt: NOW } })
    expect(email.sendInactivityDeletionWarning).toHaveBeenCalledWith(expect.objectContaining({ stage: 'reminder7' }))

    jest.clearAllMocks()
    prisma.workspace.findMany.mockResolvedValue([marked(6, { reminder7SentAt: ago(1) })])
    expect((await run()).reminders).toBe(0)
  })

  it('manda el aviso de 1 día', async () => {
    prisma.workspace.findMany.mockResolvedValue([marked(1, { reminder7SentAt: ago(6) })])
    await run()
    expect(email.sendInactivityDeletionWarning).toHaveBeenCalledWith(expect.objectContaining({ stage: 'reminder1' }))
  })

  it('levanta la marca si hubo un ingreso después o si pasó a estar exento', async () => {
    prisma.workspace.findMany.mockResolvedValue([
      marked(20),
      { ...marked(20), id: 2, subscription: { stripeSubId: 'sub_9', status: 'active' } },
    ])
    prisma.userLogin.groupBy.mockResolvedValue([{ workspaceId: 1, _max: { loginAt: ago(1) } }])
    const r = await run()
    expect(r.unmarked).toBe(2)
    expect(email.sendInactivityDeletionWarning).not.toHaveBeenCalled()
  })
})

describe('executeDueDeletions', () => {
  const exec = jest.fn().mockResolvedValue()
  const due = reason => ({ workspaceId: 1, reason, workspace: { name: 'Acme', slug: 'acme' } })
  const markedReq = { reason: 'inactivity', cancelledAt: null, requestedAt: ago(30), scheduledAt: ago(0) }

  beforeEach(() => exec.mockClear())

  it('ejecuta las del owner sin más chequeos', async () => {
    prisma.workspaceDeletionRequest.findMany.mockResolvedValue([due('owner')])
    expect(await svc.executeDueDeletions({ now: NOW, executeWorkspaceDeletion: exec })).toEqual({ due: 1, deleted: 1 })
    expect(exec).toHaveBeenCalledWith(1)
  })

  it('borra una de inactividad si nada cambió desde la marca', async () => {
    prisma.workspaceDeletionRequest.findMany.mockResolvedValue([due('inactivity')])
    prisma.workspace.findUnique.mockResolvedValue(ws({ deletionRequest: markedReq }))
    prisma.userLogin.findFirst.mockResolvedValue(null)
    await svc.executeDueDeletions({ now: NOW, executeWorkspaceDeletion: exec })
    expect(exec).toHaveBeenCalledWith(1)
    expect(prisma.userLogin.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { workspaceId: 1, loginAt: { gt: markedReq.requestedAt } },
    }))
    expect(email.sendPlatformNotification).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['hubo un ingreso después de la marca', () => prisma.userLogin.findFirst.mockResolvedValue({ id: 9 })],
    ['el borrado por inactividad se apagó', () => settings({ inactivityDeletionEnabled: false })],
    ['empezó a pagar', () => prisma.workspace.findUnique.mockResolvedValue(ws({ deletionRequest: markedReq, subscription: { stripeSubId: 's', status: 'active' } }))],
    ['lo excluyeron a mano', () => prisma.workspace.findUnique.mockResolvedValue(ws({ deletionRequest: markedReq, inactivityDeletionExempt: true }))],
  ])('no borra y cancela la marca si %s', async (_why, arrange) => {
    prisma.workspaceDeletionRequest.findMany.mockResolvedValue([due('inactivity')])
    prisma.workspace.findUnique.mockResolvedValue(ws({ deletionRequest: markedReq }))
    prisma.userLogin.findFirst.mockResolvedValue(null)
    arrange()
    expect(await svc.executeDueDeletions({ now: NOW, executeWorkspaceDeletion: exec })).toEqual({ due: 1, deleted: 0 })
    expect(exec).not.toHaveBeenCalled()
    expect(prisma.workspaceDeletionRequest.updateMany).toHaveBeenCalledWith({
      where: { workspaceId: 1, reason: 'inactivity', cancelledAt: null }, data: { cancelledAt: NOW, cancelledById: null },
    })
  })
})
