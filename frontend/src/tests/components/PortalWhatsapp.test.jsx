import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

vi.mock('axios', () => ({ default: vi.fn() }))
import axios from 'axios'
import PortalWhatsappInbox from '../../components/portal/PortalWhatsappInbox'
import PortalWhatsappBot from '../../components/portal/PortalWhatsappBot'

// Responde según método + final de la URL; lo que no está en el mapa, 404.
function route(map) {
  axios.mockImplementation(async ({ method, url, data }) => {
    const path = url.replace(/^.*\/whatsapp/, '')
    const handler = map[`${method} ${path}`]
    if (!handler) throw Object.assign(new Error('404'), { response: { status: 404, data: { error: 'no' } } })
    const out = typeof handler === 'function' ? handler(data) : handler
    if (out instanceof Error) throw out
    return { data: out }
  })
}

const conversation = {
  id: 7, contactName: 'Ana', phoneE164: '+5491100000000', lastMessageAt: new Date().toISOString(),
  lastMessage: { content: 'Hola, ¿hacen envíos?' }, awaitingReply: true, handledBy: 'bot',
}

function messagesFor({ windowOpen = true, botEnabled = true } = {}) {
  return {
    conversation: { ...conversation, botEnabled, sessionExpiresAt: windowOpen ? new Date(Date.now() + 3600e3).toISOString() : null },
    messages: [
      { id: 1, direction: 'in', content: 'Hola, ¿hacen envíos?', createdAt: new Date().toISOString() },
      { id: 2, direction: 'out', sender: 'Bot', content: 'Sí, a todo el país', createdAt: new Date().toISOString() },
    ],
  }
}

describe('PortalWhatsappInbox', () => {
  beforeEach(() => { axios.mockReset() })

  it('manda el token del portal y lista las conversaciones', async () => {
    route({ 'get /conversations': [conversation] })
    render(<PortalWhatsappInbox slug="acme" token="tok-portal" />)
    expect(await screen.findByText('Ana')).toBeInTheDocument()
    expect(axios).toHaveBeenCalledWith(expect.objectContaining({
      url: expect.stringContaining('/api/public/client-portal/acme/whatsapp/conversations'),
      headers: { Authorization: 'Bearer tok-portal' },
    }))
  })

  it('muestra el vacío cuando no hay conversaciones', async () => {
    route({ 'get /conversations': [] })
    render(<PortalWhatsappInbox slug="acme" token="t" />)
    expect(await screen.findByText('Todavía no hay conversaciones')).toBeInTheDocument()
  })

  it('abre una conversación y responde dentro de la ventana de 24 h', async () => {
    const sent = vi.fn(() => ({ ok: true }))
    route({
      'get /conversations': [conversation],
      'get /conversations/7/messages': messagesFor(),
      'post /conversations/7/messages': sent,
    })
    render(<PortalWhatsappInbox slug="acme" token="t" />)
    fireEvent.click(await screen.findByText('Ana'))
    expect(await screen.findByText('Sí, a todo el país')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Respuesta'), { target: { value: 'Te escribo yo' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    await waitFor(() => expect(sent).toHaveBeenCalledWith({ content: 'Te escribo yo' }))
  })

  it('fuera de la ventana de 24 h no deja escribir', async () => {
    route({
      'get /conversations': [conversation],
      'get /conversations/7/messages': messagesFor({ windowOpen: false }),
    })
    render(<PortalWhatsappInbox slug="acme" token="t" />)
    fireEvent.click(await screen.findByText('Ana'))
    expect(await screen.findByText(/WhatsApp no deja responder con texto libre/)).toBeInTheDocument()
    expect(screen.queryByLabelText('Respuesta')).not.toBeInTheDocument()
  })

  it('devuelve la conversación al bot con una nota', async () => {
    const toggled = vi.fn(() => ({ ok: true }))
    route({
      'get /conversations': [conversation],
      'get /conversations/7/messages': messagesFor({ botEnabled: false }),
      'patch /conversations/7/bot': toggled,
    })
    render(<PortalWhatsappInbox slug="acme" token="t" />)
    fireEvent.click(await screen.findByText('Ana'))
    fireEvent.click(await screen.findByRole('button', { name: 'Devolver al bot' }))
    fireEvent.change(screen.getByLabelText('Indicación para el bot (opcional)'), { target: { value: 'Ya le pasé el precio' } })
    const buttons = screen.getAllByRole('button', { name: 'Devolver al bot' })
    fireEvent.click(buttons[buttons.length - 1])
    await waitFor(() => expect(toggled).toHaveBeenCalledWith({ botEnabled: true, note: 'Ya le pasé el precio' }))
  })

  it('un 401 pide volver a ingresar', async () => {
    const requireReauth = vi.fn()
    route({ 'get /conversations': Object.assign(new Error('401'), { response: { status: 401, data: {} } }) })
    render(<PortalWhatsappInbox slug="acme" token="t" requireReauth={requireReauth} />)
    await waitFor(() => expect(requireReauth).toHaveBeenCalled())
  })
})

const bot = {
  enabled: true, modelName: 'Claude Haiku', monthlyCostCapUsd: 15, testsPerDay: 20,
  prompt: 'Somos una panadería', examples: [{ question: '¿Abren domingos?', answer: 'Sí, de 8 a 13' }],
  blockedWords: ['política'], escalationWords: ['reclamo'], handoffMessage: 'Te paso con alguien',
  scheduleMode: 'always', schedule: [], outOfHoursMessage: null,
}

describe('PortalWhatsappBot', () => {
  beforeEach(() => { axios.mockReset() })

  it('muestra modelo, estado y gasto en lectura y carga el formulario', async () => {
    route({ 'get /bot': bot, 'get /bot/usage': { costUsd: 1.5 }, 'get /bot/documents': [{ id: 1, fileName: 'precios.pdf' }] })
    render(<PortalWhatsappBot slug="acme" token="t" />)
    expect(await screen.findByDisplayValue('Somos una panadería')).toBeInTheDocument()
    expect(screen.getByText('Respondiendo')).toBeInTheDocument()
    expect(screen.getByText('Claude Haiku')).toBeInTheDocument()
    expect(screen.getByText(/USD 1\.50 de USD 15/)).toBeInTheDocument()
    expect(await screen.findByText('precios.pdf')).toBeInTheDocument()
    // No hay controles para el modelo ni el tope.
    expect(screen.queryByLabelText(/modelo/i)).not.toBeInTheDocument()
  })

  it('guarda solo los campos editables, con las palabras como lista', async () => {
    const saved = vi.fn(body => ({ ...bot, ...body }))
    route({ 'get /bot': bot, 'get /bot/usage': null, 'get /bot/documents': [], 'put /bot': saved })
    render(<PortalWhatsappBot slug="acme" token="t" />)
    fireEvent.change(await screen.findByLabelText('Cuándo pasarle a una persona'), { target: { value: 'reclamo\n devolución \n' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))
    await waitFor(() => expect(saved).toHaveBeenCalled())
    const body = saved.mock.calls[0][0]
    expect(body.escalationWords).toEqual(['reclamo', 'devolución'])
    expect(body).not.toHaveProperty('modelName')
    expect(body).not.toHaveProperty('monthlyCostCapUsd')
    expect(body).not.toHaveProperty('enabled')
  })

  it('muestra el error del backend al guardar', async () => {
    route({
      'get /bot': bot, 'get /bot/usage': null, 'get /bot/documents': [],
      'put /bot': Object.assign(new Error('400'), { response: { status: 400, data: { error: 'El horario no es válido' } } }),
    })
    render(<PortalWhatsappBot slug="acme" token="t" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Guardar cambios' }))
    expect(await screen.findByText('El horario no es válido')).toBeInTheDocument()
  })

  it('el playground prueba con lo que hay en el formulario y avisa el límite diario', async () => {
    const tested = vi.fn(() => ({ replyText: 'Sí, abrimos los domingos', escalate: false }))
    route({ 'get /bot': bot, 'get /bot/usage': null, 'get /bot/documents': [], 'post /bot/test': tested })
    render(<PortalWhatsappBot slug="acme" token="t" />)
    fireEvent.change(await screen.findByLabelText('Mensaje de prueba'), { target: { value: '¿Abren el domingo?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Probar' }))
    expect(await screen.findByText('Sí, abrimos los domingos')).toBeInTheDocument()
    expect(tested.mock.calls[0][0].config.prompt).toBe('Somos una panadería')
    expect(screen.getByText(/Hasta 20 pruebas por día/)).toBeInTheDocument()
  })

  it('el playground muestra el límite cuando el backend lo corta', async () => {
    route({
      'get /bot': bot, 'get /bot/usage': null, 'get /bot/documents': [],
      'post /bot/test': Object.assign(new Error('429'), { response: { status: 429, data: { error: 'Llegaste al límite de pruebas de hoy' } } }),
    })
    render(<PortalWhatsappBot slug="acme" token="t" />)
    fireEvent.change(await screen.findByLabelText('Mensaje de prueba'), { target: { value: 'Hola' } })
    fireEvent.click(screen.getByRole('button', { name: 'Probar' }))
    expect(await screen.findByText('Llegaste al límite de pruebas de hoy')).toBeInTheDocument()
  })
})
