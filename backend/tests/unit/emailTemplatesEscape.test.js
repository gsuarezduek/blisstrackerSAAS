/**
 * Plantillas de mail: los datos que escribió una persona entran escapados al HTML.
 * El caso más expuesto es la invitación: el nombre del workspace lo elige quien lo
 * registra y el mail llega a cualquier dirección. Sin escapar, ese nombre podía
 * meter un link de phishing con la marca de BlissTracker. El asunto es texto plano
 * y queda igual.
 */
jest.mock('resend', () => {
  const send = jest.fn().mockResolvedValue({ error: null })
  return { Resend: jest.fn(() => ({ emails: { send } })), __send: send }
})
jest.mock('../../src/lib/prisma', () => ({
  emailLog:     { create: jest.fn().mockResolvedValue({}) },
  emailSender:  { findFirst: jest.fn().mockResolvedValue(null) },
}))
jest.mock('../../src/lib/platformSettings', () => ({ getSetting: jest.fn().mockResolvedValue(null) }))

const { __send: send } = require('resend')
const { escHtml } = require('../../src/services/email/_shared')
const { sendInvitationEmail, sendWorkspaceDeletionWarning } = require('../../src/services/email/workspaceEmails')
const { sendPasswordReset, sendEmailChangedNotice } = require('../../src/services/email/accountEmails')
const { sendSalesReminderEmail, sendGameFinishedEmail } = require('../../src/services/email/ventasWhatsappEmails')

const EVIL = '<a href="https://phish.example">Verificá tu cuenta</a>'
const lastHtml = () => send.mock.calls.at(-1)[0].html

beforeEach(() => send.mockClear())

describe('escHtml', () => {
  test('escapa también comillas', () => {
    expect(escHtml(`<b title="x" data-y='z'>&</b>`)).toBe('&lt;b title=&quot;x&quot; data-y=&#39;z&#39;&gt;&amp;&lt;/b&gt;')
    expect(escHtml(null)).toBe('')
  })
})

describe('plantillas', () => {
  test('invitación: nombre del workspace y de quien invita', async () => {
    await sendInvitationEmail('a@b.com', EVIL, EVIL, 'https://app/join?t=1', 1)
    const html = lastHtml()
    expect(html).not.toContain('<a href="https://phish.example">')
    expect(html).toContain(escHtml(EVIL))
    // El asunto es texto plano: no se escapa.
    expect(send.mock.calls.at(-1)[0].subject).toContain(EVIL)
  })

  test('aviso de borrado de workspace', async () => {
    await sendWorkspaceDeletionWarning(['a@b.com'], EVIL, EVIL, 'https://app/cancel', new Date(), 1)
    expect(lastHtml()).not.toContain('<a href="https://phish.example">')
  })

  test('cuenta: nombre y email nuevo', async () => {
    await sendPasswordReset('a@b.com', EVIL, 'https://app/reset', 1)
    expect(lastHtml()).not.toContain('<a href="https://phish.example">')
    await sendEmailChangedNotice('a@b.com', EVIL, EVIL, 1)
    expect(lastHtml()).not.toContain('<a href="https://phish.example">')
  })
})

describe('Ventas y Juegos', () => {
  test('recordatorio: nombre, workspace, empresa y acción del lead', async () => {
    await sendSalesReminderEmail('a@b.com', {
      name: EVIL, workspaceName: EVIL, appUrl: 'https://app/ventas',
      overdue: [{ id: 1, company: EVIL, actionTitle: EVIL, nextActionAt: new Date() }],
    }, 1)
    expect(lastHtml()).not.toContain('<a href="https://phish.example">')
    expect(lastHtml()).toContain(escHtml(EVIL))
  })

  test('fin de juego: título, ganador y premio', async () => {
    await sendGameFinishedEmail(['a@b.com'], EVIL, { title: EVIL, prize: EVIL, scoring: 'vote' }, { label: EVIL, score: 3 }, 'https://app', 1)
    expect(lastHtml()).not.toContain('<a href="https://phish.example">')
  })
})

describe('Portal del cliente', () => {
  test('respuesta del equipo en el hilo de una pieza: título, autor, mensaje y agencia', async () => {
    const { sendContentClientReplyEmail } = require('../../src/services/email/clientPortalEmails')
    await sendContentClientReplyEmail('cliente@b.com', {
      projectName: EVIL, pieceTitle: EVIL, workspaceName: EVIL, portalUrl: 'https://ws/report/x?mt=1',
      messages: [{ author: EVIL, body: EVIL }],
    }, 1)
    expect(lastHtml()).not.toContain('<a href="https://phish.example">')
    expect(lastHtml()).toContain(escHtml(EVIL))
  })
})
