// Salud del webhook de WhatsApp (services/whatsappWebhookHealth.service.js):
// detectar que Chakra dejó de mandar eventos, avisar una vez por episodio y volver
// a 'ok' solo cuando llega un evento válido.
jest.mock('../../src/lib/prisma', () => ({
  whatsappAccount: { update: jest.fn(), findMany: jest.fn() },
  whatsappMessage: { findMany: jest.fn(), count: jest.fn() },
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
  markWebhookAlive, markBadSignature, evaluateAccount, checkAccount, handleAccountUpdate,
} = require('../../src/services/whatsappWebhookHealth.service')

const MIN = 60 * 1000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const NOW = new Date('2026-11-27T15:00:00Z')

const account = (over = {}) => ({
  id: 1, workspaceId: 9, phoneNumberId: 'pn', displayPhoneNumber: '+54 11 5555-0000',
  connectedAt: new Date(NOW - 60 * DAY),
  lastWebhookAt: new Date(NOW - 2 * HOUR),
  webhookHealth: 'ok', webhookHealthSince: null, webhookHealthNotifiedAt: null,
  ...over,
})

beforeEach(() => {
  jest.clearAllMocks()
  prisma.whatsappMessage.findMany.mockResolvedValue([])
  prisma.whatsappMessage.count.mockResolvedValue(0)
  prisma.whatsappAccount.update.mockImplementation(({ data }) => Promise.resolve({ ...account(), ...data }))
  prisma.workspaceMember.findMany.mockResolvedValue([{ userId: 1 }, { userId: 2 }])
  prisma.workspace.findUnique.mockResolvedValue({ name: 'Bliss', slug: 'bliss' })
})

describe('evaluateAccount', () => {
  it('unconfirmed: envíos nuestros a 2+ chats sin ningún evento posterior', async () => {
    prisma.whatsappMessage.findMany.mockResolvedValue([{ conversationId: 1 }, { conversationId: 2 }])
    expect(await evaluateAccount(account(), NOW)).toBe('unconfirmed')
    const { where, distinct, take } = prisma.whatsappMessage.findMany.mock.calls[0][0]
    expect(where.direction).toBe('out')
    expect(where.senderType).toEqual({ not: 'app_echo' })
    expect(where.conversation).toEqual({ accountId: 1 })
    expect(where.createdAt.gt).toEqual(account().lastWebhookAt)
    expect(where.createdAt.lte).toEqual(new Date(NOW - 20 * MIN))
    expect(distinct).toEqual(['conversationId'])
    expect(take).toBe(2)
  })

  it('un solo chat sin confirmar no alcanza (puede ser ese contacto)', async () => {
    prisma.whatsappMessage.findMany.mockResolvedValue([{ conversationId: 1 }])
    expect(await evaluateAccount(account(), NOW)).toBe('ok')
  })

  it('silent: más de un día sin nada cuando lo habitual son varios mensajes por día', async () => {
    prisma.whatsappMessage.count.mockResolvedValue(70) // 5/día los 14 días previos
    const acc = account({ lastWebhookAt: new Date(NOW - 26 * HOUR) })
    expect(await evaluateAccount(acc, NOW)).toBe('silent')
    // La base son los 14 días ANTERIORES al silencio, no los últimos 14.
    const { createdAt } = prisma.whatsappMessage.count.mock.calls[0][0].where
    expect(createdAt.lte).toEqual(acc.lastWebhookAt)
    expect(createdAt.gte).toEqual(new Date(acc.lastWebhookAt - 14 * DAY))
  })

  it('un número con poco tráfico no se marca por un día de silencio', async () => {
    prisma.whatsappMessage.count.mockResolvedValue(7) // 0,5/día → esperados ~0,5
    expect(await evaluateAccount(account({ lastWebhookAt: new Date(NOW - 26 * HOUR) }), NOW)).toBe('ok')
  })

  it('menos de 24 h de silencio ni siquiera mira la base', async () => {
    expect(await evaluateAccount(account({ lastWebhookAt: new Date(NOW - 20 * HOUR) }), NOW)).toBe('ok')
    expect(prisma.whatsappMessage.count).not.toHaveBeenCalled()
  })

  it('sin ningún evento todavía, cuenta desde que se conectó', async () => {
    const acc = account({ lastWebhookAt: null, connectedAt: new Date(NOW - 3 * HOUR) })
    await evaluateAccount(acc, NOW)
    expect(prisma.whatsappMessage.findMany.mock.calls[0][0].where.createdAt.gt).toEqual(acc.connectedAt)
  })

  it('bad_signature la decide el webhook: el cron la respeta', async () => {
    expect(await evaluateAccount(account({ webhookHealth: 'bad_signature' }), NOW)).toBe('bad_signature')
    expect(prisma.whatsappMessage.findMany).not.toHaveBeenCalled()
  })

  it('disconnected también la decide el webhook (aviso de Meta)', async () => {
    expect(await evaluateAccount(account({ webhookHealth: 'disconnected' }), NOW)).toBe('disconnected')
    expect(prisma.whatsappMessage.findMany).not.toHaveBeenCalled()
  })
})

describe('checkAccount', () => {
  it('al salir de ok: marca el episodio, emite y avisa a los admins una vez', async () => {
    prisma.whatsappMessage.findMany.mockResolvedValue([{ conversationId: 1 }, { conversationId: 2 }])
    expect(await checkAccount(account(), NOW)).toBe('unconfirmed')

    expect(prisma.whatsappAccount.update.mock.calls[0][0].data).toEqual({ webhookHealth: 'unconfirmed', webhookHealthSince: NOW })
    expect(emitTo).toHaveBeenCalledWith('workspace:9', 'whatsapp:health', expect.objectContaining({ webhookHealth: 'unconfirmed' }))
    // Número de Ventas: solo admins y owners (el de un proyecto suma a su equipo).
    expect(prisma.workspaceMember.findMany.mock.calls[0][0].where).toEqual({ workspaceId: 9, active: true, OR: [{ role: { in: ['admin', 'owner'] } }] })
    const { data } = prisma.notification.createMany.mock.calls[0][0]
    expect(data.map(n => n.userId)).toEqual([1, 2])
    expect(data[0]).toMatchObject({ workspaceId: 9, type: 'WHATSAPP_CONNECTION' })
    expect(data[0].message).toContain('+54 11 5555-0000')
    expect(prisma.whatsappAccount.update.mock.calls[1][0].data).toEqual({ webhookHealthNotifiedAt: NOW })
  })

  it('ya avisado en este episodio: no vuelve a avisar', async () => {
    prisma.whatsappMessage.findMany.mockResolvedValue([{ conversationId: 1 }, { conversationId: 2 }])
    const since = new Date(NOW - HOUR)
    await checkAccount(account({ webhookHealth: 'unconfirmed', webhookHealthSince: since, webhookHealthNotifiedAt: since }), NOW)
    expect(prisma.whatsappAccount.update).not.toHaveBeenCalled()
    expect(prisma.notification.createMany).not.toHaveBeenCalled()
  })

  it('empeorar dentro del episodio (silent → unconfirmed) no lo reinicia ni re-avisa', async () => {
    prisma.whatsappMessage.findMany.mockResolvedValue([{ conversationId: 1 }, { conversationId: 2 }])
    const since = new Date(NOW - 5 * HOUR)
    await checkAccount(account({ webhookHealth: 'silent', webhookHealthSince: since, webhookHealthNotifiedAt: since }), NOW)
    expect(prisma.whatsappAccount.update.mock.calls[0][0].data).toEqual({ webhookHealth: 'unconfirmed' })
    expect(prisma.notification.createMany).not.toHaveBeenCalled()
  })

  it('el cron nunca mejora el estado (eso lo hace el webhook)', async () => {
    const since = new Date(NOW - 5 * HOUR)
    await checkAccount(account({ webhookHealth: 'unconfirmed', webhookHealthSince: since, webhookHealthNotifiedAt: since }), NOW)
    expect(prisma.whatsappAccount.update).not.toHaveBeenCalled()
  })

  it('firma inválida: espera 15 min antes de avisar', async () => {
    await checkAccount(account({ webhookHealth: 'bad_signature', webhookHealthSince: new Date(NOW - 5 * MIN) }), NOW)
    expect(prisma.notification.createMany).not.toHaveBeenCalled()

    await checkAccount(account({ webhookHealth: 'bad_signature', webhookHealthSince: new Date(NOW - 20 * MIN) }), NOW)
    expect(prisma.notification.createMany).toHaveBeenCalledTimes(1)
    expect(prisma.notification.createMany.mock.calls[0][0].data[0].message).toContain('firma inválida')
  })

  it('sano: no toca nada', async () => {
    expect(await checkAccount(account(), NOW)).toBe('ok')
    expect(prisma.whatsappAccount.update).not.toHaveBeenCalled()
    expect(emitTo).not.toHaveBeenCalled()
  })
})

describe('markWebhookAlive', () => {
  it('cuenta sana con un evento reciente: no escribe (una vez por minuto alcanza)', async () => {
    await markWebhookAlive(account({ lastWebhookAt: new Date(NOW - 30 * 1000) }), NOW)
    expect(prisma.whatsappAccount.update).not.toHaveBeenCalled()
  })

  it('cuenta sana: refresca lastWebhookAt sin emitir', async () => {
    await markWebhookAlive(account({ lastWebhookAt: new Date(NOW - 5 * MIN) }), NOW)
    expect(prisma.whatsappAccount.update.mock.calls[0][0].data).toEqual({ lastWebhookAt: NOW })
    expect(emitTo).not.toHaveBeenCalled()
  })

  it('cuenta caída: vuelve a ok, emite y apaga los avisos de la campana', async () => {
    await markWebhookAlive(account({ webhookHealth: 'unconfirmed', webhookHealthSince: new Date(NOW - DAY), lastWebhookAt: new Date(NOW - 2 * DAY) }), NOW)
    expect(prisma.whatsappAccount.update.mock.calls[0][0].data).toEqual({ lastWebhookAt: NOW, webhookHealth: 'ok', webhookHealthSince: null, disconnectReason: null })
    expect(emitTo).toHaveBeenCalledWith('workspace:9', 'whatsapp:health', expect.objectContaining({ webhookHealth: 'ok' }))
    expect(prisma.notification.updateMany.mock.calls[0][0]).toEqual({
      where: { workspaceId: 9, type: 'WHATSAPP_CONNECTION', read: false },
      data: { read: true },
    })
  })

  it('un error de DB no rompe el webhook', async () => {
    prisma.whatsappAccount.update.mockRejectedValue(new Error('db caída'))
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    await expect(markWebhookAlive(account({ lastWebhookAt: null }), NOW)).resolves.toBeUndefined()
    spy.mockRestore()
  })
})

describe('markBadSignature', () => {
  it('marca y emite la primera vez; si ya estaba, no reescribe', async () => {
    await markBadSignature(account(), NOW)
    expect(prisma.whatsappAccount.update.mock.calls[0][0].data).toEqual({ webhookHealth: 'bad_signature', webhookHealthSince: NOW })
    expect(emitTo).toHaveBeenCalledWith('workspace:9', 'whatsapp:health', expect.objectContaining({ webhookHealth: 'bad_signature' }))

    jest.clearAllMocks()
    await markBadSignature(account({ webhookHealth: 'bad_signature' }), NOW)
    expect(prisma.whatsappAccount.update).not.toHaveBeenCalled()
  })
})

describe('handleAccountUpdate (aviso de Meta sobre la conexión)', () => {
  const admins = [
    { userId: 1, user: { email: 'ana@x.com', name: 'Ana' } },
    { userId: 2, user: { email: null, name: 'Sin mail' } },
  ]

  it('PARTNER_REMOVED por inactividad: marca desconectado, avisa en la campana y por mail', async () => {
    prisma.workspaceMember.findMany.mockResolvedValue(admins)
    const outcome = await handleAccountUpdate(account(), { kind: 'account_update', event: 'PARTNER_REMOVED', reason: 'PRIMARY_INACTIVITY' }, NOW)
    expect(outcome).toBe('disconnected')

    expect(prisma.whatsappAccount.update.mock.calls[0][0].data).toEqual({
      webhookHealth: 'disconnected', disconnectReason: 'PRIMARY_INACTIVITY',
      webhookHealthSince: NOW, webhookHealthNotifiedAt: NOW,
    })
    expect(emitTo).toHaveBeenCalledWith('workspace:9', 'whatsapp:health', expect.objectContaining({
      webhookHealth: 'disconnected', disconnectReason: 'PRIMARY_INACTIVITY',
    }))

    const { data } = prisma.notification.createMany.mock.calls[0][0]
    expect(data.map(n => n.userId)).toEqual([1, 2])
    expect(data[0].type).toBe('WHATSAPP_CONNECTION')
    expect(data[0].message).toContain('14 días')
    expect(data[0].message).toContain('Chakra')

    // Un mail por admin con dirección, con el link a la bandeja del workspace.
    expect(sendWhatsappAccountAlertEmail).toHaveBeenCalledTimes(1)
    const [to, payload, workspaceId] = sendWhatsappAccountAlertEmail.mock.calls[0]
    expect(to).toBe('ana@x.com')
    expect(workspaceId).toBe(9)
    expect(payload.url).toContain('bliss')
    expect(payload.url).toContain('/admin/ventas?tab=whatsapp')
    expect(payload.subject).toContain('+54 11 5555-0000')
    expect(payload.steps.join(' ')).toContain('Abrí la app')
  })

  it('el mismo aviso dos veces (Meta reintenta) no vuelve a avisar', async () => {
    await handleAccountUpdate(
      account({ webhookHealth: 'disconnected', disconnectReason: 'PRIMARY_INACTIVITY' }),
      { event: 'PARTNER_REMOVED', reason: 'PRIMARY_INACTIVITY' }, NOW,
    )
    expect(prisma.whatsappAccount.update).not.toHaveBeenCalled()
    expect(prisma.notification.createMany).not.toHaveBeenCalled()
  })

  it('sin disconnection_info usa el nombre del evento como motivo', async () => {
    await handleAccountUpdate(account(), { event: 'ACCOUNT_OFFBOARDED', reason: null }, NOW)
    expect(prisma.whatsappAccount.update.mock.calls[0][0].data.disconnectReason).toBe('ACCOUNT_OFFBOARDED')
    expect(prisma.notification.createMany.mock.calls[0][0].data[0].message).toContain('reconectarlo solo')
  })

  it('ACCOUNT_RECONNECTED: vuelve a ok y apaga los avisos', async () => {
    const outcome = await handleAccountUpdate(
      account({ webhookHealth: 'disconnected', disconnectReason: 'ACCOUNT_OFFBOARDED' }),
      { event: 'ACCOUNT_RECONNECTED' }, NOW,
    )
    expect(outcome).toBe('reconnected')
    expect(prisma.whatsappAccount.update.mock.calls[0][0].data).toEqual({ webhookHealth: 'ok', webhookHealthSince: null, disconnectReason: null })
    expect(prisma.notification.updateMany.mock.calls[0][0].where).toEqual({ workspaceId: 9, type: 'WHATSAPP_CONNECTION', read: false })
  })

  it('un aviso que no manejamos queda en el log y no toca la cuenta', async () => {
    const spy = jest.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await handleAccountUpdate(account(), { event: 'PMA_DELETED' }, NOW)).toBeNull()
    expect(prisma.whatsappAccount.update).not.toHaveBeenCalled()
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })

  it('el cron no re-avisa una desconexión que ya avisó el webhook', async () => {
    await checkAccount(account({ webhookHealth: 'disconnected', webhookHealthSince: new Date(NOW - HOUR), webhookHealthNotifiedAt: new Date(NOW - HOUR) }), NOW)
    expect(prisma.notification.createMany).not.toHaveBeenCalled()
  })
})

describe('markWebhookAlive con la cuenta desconectada', () => {
  const disconnected = () => account({ webhookHealth: 'disconnected', disconnectReason: 'PRIMARY_INACTIVITY', webhookHealthSince: new Date(NOW - HOUR), lastWebhookAt: new Date(NOW - HOUR) })

  it('una confirmación de entrega no la saca (puede ser de un envío viejo)', async () => {
    await markWebhookAlive(disconnected(), NOW, { kind: 'status' })
    expect(prisma.whatsappAccount.update.mock.calls[0][0].data).toEqual({ lastWebhookAt: NOW })
    expect(emitTo).not.toHaveBeenCalled()
  })

  it('un mensaje entrante sí: vuelve a ok', async () => {
    await markWebhookAlive(disconnected(), NOW, { kind: 'message' })
    expect(prisma.whatsappAccount.update.mock.calls[0][0].data).toEqual({ lastWebhookAt: NOW, webhookHealth: 'ok', webhookHealthSince: null, disconnectReason: null })
    expect(emitTo).toHaveBeenCalledWith('workspace:9', 'whatsapp:health', expect.objectContaining({ webhookHealth: 'ok' }))
  })
})
