// Recordatorio de abrir la app de WhatsApp Business en un número con Coexistence
// (services/whatsappAppActivity.service.js): Meta corta la conexión con la API si
// el celular pasa ~14 días sin abrir la app. Se avisa a los 10 y a los 12 días.
jest.mock('../../src/lib/prisma', () => ({
  whatsappAccount: { update: jest.fn(), updateMany: jest.fn(), findMany: jest.fn() },
  workspaceMember: { findMany: jest.fn() },
  workspace:       { findUnique: jest.fn() },
  notification:    { createMany: jest.fn(), updateMany: jest.fn() },
}))
jest.mock('../../src/lib/socket', () => ({ emitTo: jest.fn() }))
jest.mock('../../src/services/email.service', () => ({ sendWhatsappAccountAlertEmail: jest.fn() }))

const prisma = require('../../src/lib/prisma')
const { emitTo } = require('../../src/lib/socket')
const { sendWhatsappAccountAlertEmail } = require('../../src/services/email.service')
const {
  calendarDaysSince, reminderStageFor, markAppActivity, checkAccountAppActivity, checkAllAppActivity,
} = require('../../src/services/whatsappAppActivity.service')
const { parseInboundEvent } = require('../../src/lib/whatsappProvider/chakra')

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
// 09:00 ART, la hora del cron.
const NOW = new Date('2026-12-24T12:00:00Z')

const account = (over = {}) => ({
  id: 1, workspaceId: 9, phoneNumberId: 'pn', displayPhoneNumber: '+54 11 5555-0000',
  status: 'active', webhookHealth: 'ok',
  coexistence: true, lastAppActivityAt: new Date(NOW - 3 * DAY), appReminderStage: 0,
  workspace: { timezone: 'America/Argentina/Buenos_Aires' },
  ...over,
})

beforeEach(() => {
  jest.clearAllMocks()
  prisma.whatsappAccount.update.mockImplementation(({ data }) => Promise.resolve({ ...account(), ...data }))
  prisma.whatsappAccount.updateMany.mockResolvedValue({ count: 1 })
  prisma.workspaceMember.findMany.mockResolvedValue([{ userId: 1, user: { email: 'ana@x.com', name: 'Ana' } }])
  prisma.workspace.findUnique.mockResolvedValue({ name: 'Bliss', slug: 'bliss' })
})

describe('calendarDaysSince', () => {
  it('cuenta días calendario en la zona del workspace, no bloques de 24 h', () => {
    // 23:30 ART del 13/12 → 09:00 ART del 24/12: 10,4 días reales, 11 de calendario.
    const from = new Date('2026-12-14T02:30:00Z')
    expect(calendarDaysSince(from, NOW, 'America/Argentina/Buenos_Aires')).toBe(11)
    // En UTC esa misma hora ya es el 14/12: 10 días.
    expect(calendarDaysSince(from, NOW, 'UTC')).toBe(10)
  })

  it('el mismo día es 0', () => {
    expect(calendarDaysSince(new Date(NOW - HOUR), NOW)).toBe(0)
  })
})

describe('reminderStageFor', () => {
  it('10 días → primer aviso, 12 → segundo', () => {
    expect(reminderStageFor(9)).toBe(0)
    expect(reminderStageFor(10)).toBe(1)
    expect(reminderStageFor(11)).toBe(1)
    expect(reminderStageFor(12)).toBe(2)
    expect(reminderStageFor(30)).toBe(2)
  })
})

describe('checkAccountAppActivity', () => {
  it('menos de 10 días: no avisa', async () => {
    expect(await checkAccountAppActivity(account(), NOW)).toBe(0)
    expect(prisma.whatsappAccount.updateMany).not.toHaveBeenCalled()
  })

  it('10 días: primer aviso, campana y mail, una sola vez', async () => {
    const acc = account({ lastAppActivityAt: new Date(NOW - 10 * DAY) })
    expect(await checkAccountAppActivity(acc, NOW)).toBe(1)

    // Reclamo condicionado a la etapa y a la última actividad que se leyó.
    expect(prisma.whatsappAccount.updateMany.mock.calls[0][0]).toEqual({
      where: { id: 1, appReminderStage: { lt: 1 }, lastAppActivityAt: acc.lastAppActivityAt },
      data: { appReminderStage: 1 },
    })
    const { data } = prisma.notification.createMany.mock.calls[0][0]
    expect(data[0]).toMatchObject({ userId: 1, workspaceId: 9, type: 'WHATSAPP_APP_INACTIVE' })
    expect(data[0].message).toContain('Hace 10 días')
    expect(data[0].message).toContain('quedan unos 4')
    expect(data[0].message).toContain('Ya abrí la app')

    expect(sendWhatsappAccountAlertEmail).toHaveBeenCalledTimes(1)
    const [to, payload] = sendWhatsappAccountAlertEmail.mock.calls[0]
    expect(to).toBe('ana@x.com')
    expect(payload.tone).toBe('amber')
    expect(emitTo).toHaveBeenCalledWith('workspace:9', 'whatsapp:health', expect.objectContaining({ appReminderStage: 1 }))
  })

  it('ya avisado el de 10: a los 11 días no repite', async () => {
    const acc = account({ lastAppActivityAt: new Date(NOW - 11 * DAY), appReminderStage: 1 })
    expect(await checkAccountAppActivity(acc, NOW)).toBe(1)
    expect(prisma.notification.createMany).not.toHaveBeenCalled()
  })

  it('12 días: segundo aviso, en rojo', async () => {
    const acc = account({ lastAppActivityAt: new Date(NOW - 12 * DAY), appReminderStage: 1 })
    expect(await checkAccountAppActivity(acc, NOW)).toBe(2)
    expect(prisma.notification.createMany.mock.calls[0][0].data[0].message).toContain('quedan unos 2')
    expect(sendWhatsappAccountAlertEmail.mock.calls[0][1].tone).toBe('red')
  })

  it('pasado el corte: un solo aviso, sin decir cuántos días quedan', async () => {
    const acc = account({ lastAppActivityAt: new Date(NOW - 20 * DAY) })
    expect(await checkAccountAppActivity(acc, NOW)).toBe(2)
    expect(prisma.notification.createMany).toHaveBeenCalledTimes(1)
    expect(prisma.notification.createMany.mock.calls[0][0].data[0].message).toContain('en cualquier momento')
  })

  it('si otra corrida o un eco se adelantaron, no avisa', async () => {
    prisma.whatsappAccount.updateMany.mockResolvedValue({ count: 0 })
    await checkAccountAppActivity(account({ lastAppActivityAt: new Date(NOW - 10 * DAY) }), NOW)
    expect(prisma.notification.createMany).not.toHaveBeenCalled()
  })

  it('no aplica sin Coexistence, con la cuenta desconectada ni sin fecha de partida', async () => {
    const old = new Date(NOW - 15 * DAY)
    for (const over of [
      { coexistence: false, lastAppActivityAt: old },
      { webhookHealth: 'disconnected', lastAppActivityAt: old },
      { status: 'disconnected', lastAppActivityAt: old },
      { lastAppActivityAt: null },
    ]) {
      await checkAccountAppActivity(account(over), NOW)
    }
    expect(prisma.whatsappAccount.updateMany).not.toHaveBeenCalled()
  })

  it('el cron solo mira cuentas activas con Coexistence', async () => {
    prisma.whatsappAccount.findMany.mockResolvedValue([])
    await checkAllAppActivity(NOW)
    expect(prisma.whatsappAccount.findMany.mock.calls[0][0].where).toEqual({ coexistence: true, status: 'active' })
  })
})

describe('markAppActivity', () => {
  it('un eco en una cuenta sin Coexistence la marca y emite', async () => {
    await markAppActivity(account({ coexistence: false, lastAppActivityAt: null }), NOW, { detected: true })
    expect(prisma.whatsappAccount.update.mock.calls[0][0].data).toEqual({ coexistence: true, lastAppActivityAt: NOW, appReminderStage: 0 })
    expect(emitTo).toHaveBeenCalledWith('workspace:9', 'whatsapp:health', expect.objectContaining({ coexistence: true }))
  })

  it('sin Coexistence y sin señal propia (una reconexión) no hace nada', async () => {
    await markAppActivity(account({ coexistence: false }), NOW)
    expect(prisma.whatsappAccount.update).not.toHaveBeenCalled()
  })

  it('varios ecos seguidos: escribe una vez por hora', async () => {
    await markAppActivity(account({ lastAppActivityAt: new Date(NOW - 10 * 60 * 1000) }), NOW, { detected: true })
    expect(prisma.whatsappAccount.update).not.toHaveBeenCalled()
  })

  it('con un aviso activo: reinicia la cuenta, apaga los avisos y emite', async () => {
    await markAppActivity(account({ lastAppActivityAt: new Date(NOW - 11 * DAY), appReminderStage: 1 }), NOW, { detected: true })
    expect(prisma.whatsappAccount.update.mock.calls[0][0].data).toEqual({ coexistence: true, lastAppActivityAt: NOW, appReminderStage: 0 })
    expect(prisma.notification.updateMany.mock.calls[0][0]).toEqual({
      where: { workspaceId: 9, type: 'WHATSAPP_APP_INACTIVE', read: false },
      data: { read: true },
    })
    expect(emitTo).toHaveBeenCalled()
  })

  it('el botón escribe aunque haya habido actividad hace un rato', async () => {
    await markAppActivity(account({ lastAppActivityAt: new Date(NOW - 10 * 60 * 1000) }), NOW, { detected: true, force: true })
    expect(prisma.whatsappAccount.update).toHaveBeenCalled()
  })

  it('un error de DB no rompe el webhook', async () => {
    prisma.whatsappAccount.update.mockRejectedValue(new Error('db caída'))
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    const acc = account({ lastAppActivityAt: null })
    await expect(markAppActivity(acc, NOW, { detected: true })).resolves.toBe(acc)
    spy.mockRestore()
  })
})

describe('parseInboundEvent: account_update', () => {
  it('PARTNER_REMOVED por inactividad: el WABA sale de waba_info, no de entry.id', () => {
    const payload = {
      object: 'whatsapp_business_account',
      entry: [{ id: '2949482758682047', time: 1797945487, changes: [{ field: 'account_update', value: {
        event: 'PARTNER_REMOVED',
        waba_info: { waba_id: '980198427658004', owner_business_id: '2329417887457253' },
        disconnection_info: { reason: 'PRIMARY_INACTIVITY', initiated_by: 'SYSTEM' },
      } }] }],
    }
    expect(parseInboundEvent(payload)).toEqual({
      kind: 'account_update', wabaId: '980198427658004', event: 'PARTNER_REMOVED',
      reason: 'PRIMARY_INACTIVITY', initiatedBy: 'SYSTEM',
    })
  })

  it('ACCOUNT_OFFBOARDED: entry.id ya es el WABA', () => {
    const payload = {
      object: 'whatsapp_business_account',
      entry: [{ id: '980198427658004', changes: [{ field: 'account_update', value: { event: 'ACCOUNT_OFFBOARDED' } }] }],
    }
    expect(parseInboundEvent(payload)).toMatchObject({ kind: 'account_update', wabaId: '980198427658004', event: 'ACCOUNT_OFFBOARDED', reason: null })
  })
})
