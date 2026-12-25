// Reglas del bot de WhatsApp (services/whatsappBotRules.service.js): horario
// en la zona del workspace, tope mensual en USD con su aviso una vez por mes, y
// retiro del bot cuando responde una persona.
jest.mock('../../src/lib/prisma', () => ({
  workspace:            { findUnique: jest.fn() },
  whatsappBotConfig:    { findUnique: jest.fn(), updateMany: jest.fn() },
  whatsappConversation: { updateMany: jest.fn() },
  notification:         { createMany: jest.fn() },
}))
jest.mock('../../src/lib/socket', () => ({ emitTo: jest.fn() }))
jest.mock('../../src/services/whatsappBotUsage.service', () => ({ monthlyUsage: jest.fn() }))
jest.mock('../../src/services/whatsappNotify.service', () => ({ salesRecipientIds: jest.fn() }))

const prisma = require('../../src/lib/prisma')
const { emitTo } = require('../../src/lib/socket')
const { monthlyUsage } = require('../../src/services/whatsappBotUsage.service')
const { salesRecipientIds } = require('../../src/services/whatsappNotify.service')
const rules = require('../../src/services/whatsappBotRules.service')

const TZ = 'America/Argentina/Buenos_Aires'
// Lunes a viernes de 9 a 18 (hora de Argentina, UTC-3).
const WEEKDAYS = [1, 2, 3, 4, 5].map(day => ({ day, from: '09:00', to: '18:00' }))
const hours = (schedule = WEEKDAYS, over = {}) => ({ scheduleMode: 'hours', schedule, ...over })

beforeEach(() => jest.clearAllMocks())

describe('sanitizeSchedule', () => {
  it('ordena por día y hora y acepta 24:00 como cierre', () => {
    const { ok, schedule } = rules.sanitizeSchedule([
      { day: 2, from: '14:00', to: '24:00' }, { day: 2, from: '08:00', to: '12:00' }, { day: 0, from: '10:00', to: '13:00' },
    ])
    expect(ok).toBe(true)
    expect(schedule).toEqual([
      { day: 0, from: '10:00', to: '13:00' }, { day: 2, from: '08:00', to: '12:00' }, { day: 2, from: '14:00', to: '24:00' },
    ])
  })

  it.each([
    [[{ day: 7, from: '09:00', to: '18:00' }], /Día/],
    [[{ day: 1, from: '9:00', to: '18:00' }], /Hora/],
    [[{ day: 1, from: '24:00', to: '24:00' }], /Hora/],
    [[{ day: 1, from: '18:00', to: '09:00' }], /anterior/],
    [Array.from({ length: 5 }, (_, i) => ({ day: 1, from: `0${i}:00`, to: `0${i}:30` })), /4 franjas/],
    ['lunes', /lista/],
  ])('rechaza %j', (input, error) => {
    const r = rules.sanitizeSchedule(input)
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(error)
  })
})

describe('isWithinSchedule / nextOpening (zona del workspace)', () => {
  // 2026-12-21 es lunes; 2026-12-25, viernes.
  it('"siempre" atiende a cualquier hora', () => {
    expect(rules.isWithinSchedule({ scheduleMode: 'always' }, new Date('2026-12-27T06:00:00Z'), TZ)).toBe(true)
  })

  it('usa la hora local, no la de UTC', () => {
    // 10:00 en Argentina = 13:00 UTC → abierto; 20:30 local = 23:30 UTC → cerrado.
    expect(rules.isWithinSchedule(hours(), new Date('2026-12-21T13:00:00Z'), TZ)).toBe(true)
    expect(rules.isWithinSchedule(hours(), new Date('2026-12-21T23:30:00Z'), TZ)).toBe(false)
    // Domingo 19:00 local (22:00 UTC): no hay franja ese día.
    expect(rules.isWithinSchedule(hours(), new Date('2026-12-27T22:00:00Z'), TZ)).toBe(false)
    // El cierre es exclusivo: 18:00 en punto ya está cerrado.
    expect(rules.isWithinSchedule(hours(), new Date('2026-12-21T21:00:00Z'), TZ)).toBe(false)
  })

  it('viernes a la noche: abre el lunes a las 9', () => {
    expect(rules.nextOpening(hours(), new Date('2026-12-25T22:00:00Z'), TZ)).toEqual(new Date('2026-12-28T12:00:00Z'))
  })

  it('antes de abrir: el mismo día', () => {
    expect(rules.nextOpening(hours(), new Date('2026-12-21T10:30:00Z'), TZ)).toEqual(new Date('2026-12-21T12:00:00Z'))
  })

  it('entre dos franjas del mismo día: la siguiente', () => {
    const split = [{ day: 1, from: '09:00', to: '13:00' }, { day: 1, from: '15:00', to: '19:00' }]
    expect(rules.nextOpening(hours(split), new Date('2026-12-21T17:00:00Z'), TZ)).toEqual(new Date('2026-12-21T18:00:00Z'))
  })

  it('una sola franja por semana: la de la semana que viene', () => {
    const mondays = [{ day: 1, from: '09:00', to: '10:00' }]
    expect(rules.nextOpening(hours(mondays), new Date('2026-12-21T13:30:00Z'), TZ)).toEqual(new Date('2026-12-28T12:00:00Z'))
  })

  it('sin franjas no hay apertura', () => {
    expect(rules.nextOpening(hours([]), new Date(), TZ)).toBeNull()
  })
})

describe('shouldSendOutOfHours', () => {
  const now = new Date('2026-12-21T23:00:00Z')
  it('como mucho uno cada 12 h, y solo si hay mensaje cargado', () => {
    const config = { outOfHoursMessage: 'Volvemos mañana a las 9' }
    expect(rules.shouldSendOutOfHours(config, { outOfHoursNotifiedAt: null }, now)).toBe(true)
    expect(rules.shouldSendOutOfHours(config, { outOfHoursNotifiedAt: new Date(+now - 11 * 3600e3) }, now)).toBe(false)
    expect(rules.shouldSendOutOfHours(config, { outOfHoursNotifiedAt: new Date(+now - 12 * 3600e3) }, now)).toBe(true)
    expect(rules.shouldSendOutOfHours({ outOfHoursMessage: '  ' }, { outOfHoursNotifiedAt: null }, now)).toBe(false)
  })
})

describe('tope mensual', () => {
  it('sanitizeCostCap: vacío o 0 es sin tope; negativo o enorme, error', () => {
    expect(rules.sanitizeCostCap('')).toEqual({ ok: true, value: null })
    expect(rules.sanitizeCostCap(0)).toEqual({ ok: true, value: null })
    expect(rules.sanitizeCostCap('12.345')).toEqual({ ok: true, value: 12.35 })
    expect(rules.sanitizeCostCap(-1).ok).toBe(false)
    expect(rules.sanitizeCostCap(1e9).ok).toBe(false)
    expect(rules.sanitizeCostCap('diez').ok).toBe(false)
  })

  it('sin tope no consulta nada', async () => {
    expect(await rules.capStatus({ monthlyCostCapUsd: null }, 9)).toMatchObject({ capUsd: null, reached: false })
    expect(monthlyUsage).not.toHaveBeenCalled()
  })

  it('compara el gasto del mes (en la zona del workspace) contra el tope', async () => {
    prisma.workspace.findUnique.mockResolvedValue({ timezone: TZ })
    monthlyUsage.mockResolvedValue({ cost: { total: 10.5 } })
    // 1° de enero a las 01:00 UTC todavía es 31 de diciembre en Argentina.
    const status = await rules.capStatus({ monthlyCostCapUsd: '10.00' }, 9, { now: new Date('2027-01-01T01:00:00Z') })
    expect(monthlyUsage).toHaveBeenCalledWith(9, '2026-12', { projectId: null })
    expect(status).toEqual({ capUsd: 10, spentUsd: 10.5, reached: true, month: '2026-12' })
  })

  it('avisa al equipo comercial una sola vez por mes', async () => {
    salesRecipientIds.mockResolvedValue([2, 5])
    prisma.whatsappBotConfig.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 })

    expect(await rules.notifyCapReached({ workspaceId: 9, configId: 1, capUsd: 10, month: '2026-12' })).toBe(true)
    expect(await rules.notifyCapReached({ workspaceId: 9, configId: 1, capUsd: 10, month: '2026-12' })).toBe(false)

    expect(prisma.whatsappBotConfig.updateMany.mock.calls[0][0].where).toEqual({
      id: 1, OR: [{ capNotifiedMonth: null }, { capNotifiedMonth: { not: '2026-12' } }],
    })
    expect(prisma.notification.createMany).toHaveBeenCalledTimes(1)
    const { data } = prisma.notification.createMany.mock.calls[0][0]
    expect(data.map(n => n.userId)).toEqual([2, 5])
    expect(data[0]).toMatchObject({ workspaceId: 9, type: 'WHATSAPP_BOT_CAP' })
    expect(data[0].message).toContain('USD 10')
  })
})

describe('stopBotOnHumanReply', () => {
  it('con la regla apagada no toca la conversación', async () => {
    prisma.whatsappBotConfig.findUnique.mockResolvedValue({ stopOnHumanReply: false })
    expect(await rules.stopBotOnHumanReply({ workspaceId: 9, conversationId: 3, reason: 'human_reply' })).toBe(false)
    expect(prisma.whatsappConversation.updateMany).not.toHaveBeenCalled()
  })

  it('con la regla prendida, el bot se retira con el motivo y se avisa en tiempo real', async () => {
    prisma.whatsappBotConfig.findUnique.mockResolvedValue({ stopOnHumanReply: true })
    prisma.whatsappConversation.updateMany.mockResolvedValue({ count: 1 })
    expect(await rules.stopBotOnHumanReply({ workspaceId: 9, conversationId: 3, reason: 'app_echo' })).toBe(true)
    expect(prisma.whatsappConversation.updateMany.mock.calls[0][0]).toEqual({
      where: { id: 3, botEnabled: true },
      data: { botEnabled: false, botStoppedReason: 'app_echo', botReplyDueAt: null, botNote: null, agentControlId: null, agentControlName: null },
    })
    expect(emitTo).toHaveBeenCalledWith('workspace:9', 'whatsapp:bot', expect.objectContaining({ conversationId: 3, botEnabled: false, botStoppedReason: 'app_echo' }))
  })

  it('si el bot ya no la atendía, no avisa de nuevo', async () => {
    prisma.whatsappBotConfig.findUnique.mockResolvedValue({ stopOnHumanReply: true })
    prisma.whatsappConversation.updateMany.mockResolvedValue({ count: 0 })
    expect(await rules.stopBotOnHumanReply({ workspaceId: 9, conversationId: 3, reason: 'human_reply' })).toBe(false)
    expect(emitTo).not.toHaveBeenCalled()
  })

  it('un error no rompe el envío', async () => {
    prisma.whatsappBotConfig.findUnique.mockRejectedValue(new Error('db'))
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    expect(await rules.stopBotOnHumanReply({ workspaceId: 9, conversationId: 3, reason: 'human_reply' })).toBe(false)
    spy.mockRestore()
  })
})
