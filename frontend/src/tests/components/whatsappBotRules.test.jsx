// Bot de WhatsApp: pestaña "Horario y reglas" (WhatsappBotRulesPanel dentro de
// WhatsappBotConfigModal) y "Devolver al bot" con indicación y "responder
// ahora" (WhatsappBotToggle).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const get = vi.fn()
const put = vi.fn()
const patch = vi.fn()
vi.mock('../../api/client', () => ({
  default: { get: (...a) => get(...a), put: (...a) => put(...a), patch: (...a) => patch(...a), post: vi.fn(), delete: vi.fn() },
}))
vi.mock('../../context/WorkspaceContext', () => ({
  useWorkspace: () => ({ workspace: { timezone: 'America/Argentina/Buenos_Aires' } }),
}))
vi.mock('../../hooks/useMyAgents', () => ({ default: () => [], agentName: a => a?.label || 'Agente' }))

import WhatsappBotConfigModal from '../../components/ventas/WhatsappBotConfigModal'
import WhatsappBotToggle from '../../components/ventas/WhatsappBotToggle'
import { defaultSchedule, invalidRange } from '../../components/ventas/WhatsappBotRulesPanel'

const CONFIG = { enabled: true, prompt: '', blockedWords: [], escalationWords: [], examples: [], handoffMessage: '', model: 'haiku-5-5', scheduleMode: 'always', schedule: [] }

beforeEach(() => {
  vi.clearAllMocks()
  get.mockImplementation(url => Promise.resolve({ data: url === '/whatsapp/bot/usage' ? { ai: { cost: { total: 3.2 } } } : [] }))
  put.mockImplementation((_, body) => Promise.resolve({ data: body }))
})

function openRules(config = CONFIG) {
  const onSaved = vi.fn()
  render(<WhatsappBotConfigModal config={config} onClose={vi.fn()} onSaved={onSaved} />)
  fireEvent.click(screen.getByRole('button', { name: 'Horario y reglas' }))
  return { onSaved }
}

describe('helpers del horario', () => {
  it('arranca de lunes a viernes de 9 a 18 y detecta franjas al revés', () => {
    expect(defaultSchedule()).toHaveLength(5)
    expect(invalidRange(defaultSchedule())).toBeNull()
    expect(invalidRange([{ day: 1, from: '18:00', to: '09:00' }])).toEqual({ day: 1, from: '18:00', to: '09:00' })
  })
})

describe('pestaña Horario y reglas', () => {
  it('pasar a "solo en horario" carga lunes a viernes y Guardar manda horario, aviso, regla y tope', async () => {
    const { onSaved } = openRules()
    fireEvent.click(screen.getByLabelText('Solo en horario de atención'))
    expect(screen.getAllByLabelText(/: desde$/)).toHaveLength(5)
    fireEvent.change(screen.getByPlaceholderText(/Te respondemos el lunes/), { target: { value: 'Volvemos el lunes' } })
    fireEvent.click(screen.getByLabelText(/El bot se retira de la conversación/))
    fireEvent.change(screen.getByLabelText('Tope mensual en USD'), { target: { value: '20' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(put.mock.calls[0][1]).toMatchObject({
      scheduleMode: 'hours', outOfHoursMessage: 'Volvemos el lunes', stopOnHumanReply: true, monthlyCostCapUsd: '20',
      schedule: expect.arrayContaining([{ day: 1, from: '09:00', to: '18:00' }]),
    })
  })

  it('muestra lo gastado en el mes junto al tope; vacío se guarda como sin tope', async () => {
    openRules()
    expect(await screen.findByText('Este mes: USD 3,20')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(put).toHaveBeenCalled())
    expect(put.mock.calls[0][1].monthlyCostCapUsd).toBeNull()
  })

  it('sin ningún día abierto no guarda y lo dice', async () => {
    openRules({ ...CONFIG, scheduleMode: 'hours', schedule: [{ day: 1, from: '09:00', to: '18:00' }] })
    fireEvent.click(screen.getByLabelText('Lunes'))
    expect(screen.getByText('Marcá al menos un día para poder guardar.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByText(/marcá al menos un día\.$/)).toBeInTheDocument()
    expect(put).not.toHaveBeenCalled()
  })

  it('una franja al revés no se guarda', async () => {
    openRules({ ...CONFIG, scheduleMode: 'hours', schedule: [{ day: 1, from: '09:00', to: '18:00' }] })
    fireEvent.change(screen.getByLabelText('Lunes: hasta'), { target: { value: '08:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByText(/Revisá el horario/)).toBeInTheDocument()
    expect(put).not.toHaveBeenCalled()
  })

  it('un error del servidor al guardar se muestra', async () => {
    put.mockRejectedValue({ response: { data: { error: 'El tope mensual no puede superar USD 100000' } } })
    openRules()
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByText('El tope mensual no puede superar USD 100000')).toBeInTheDocument()
  })
})

describe('Devolver al bot', () => {
  const renderToggle = (props = {}) => {
    const onChanged = vi.fn()
    render(<WhatsappBotToggle conversationId={3} botEnabled={false} agentControl={null} workspaceBotEnabled onChanged={onChanged} {...props} />)
    return { onChanged }
  }

  it('dice por qué se retiró el bot', () => {
    renderToggle({ botStoppedReason: 'app_echo' })
    expect(screen.getByText('Vos')).toHaveAttribute('title', expect.stringContaining('respondieron desde el celular'))
  })

  it('pide indicación y "responder ahora", y avisa que el bot está respondiendo', async () => {
    patch.mockResolvedValue({ data: { botEnabled: true, agentControl: null, botNote: 'Ofrecele turno el martes', botStoppedReason: null, replying: true } })
    const { onChanged } = renderToggle()
    fireEvent.click(screen.getByRole('button', { name: 'Devolver al bot' }))
    fireEvent.change(screen.getByPlaceholderText(/ofrecele turno/), { target: { value: '  Ofrecele turno el martes ' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Devolver al bot' }).at(-1))

    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(patch).toHaveBeenCalledWith('/whatsapp/conversations/3/bot', { botEnabled: true, botNote: 'Ofrecele turno el martes', replyNow: true })
    expect(onChanged.mock.calls[0][3]).toEqual({ botStoppedReason: null, botNote: 'Ofrecele turno el martes' })
    expect(await screen.findByText('El bot está respondiendo…')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('si falla, el error se ve en el diálogo', async () => {
    patch.mockRejectedValue({ response: { data: { error: 'Conversación no encontrada' } } })
    renderToggle()
    fireEvent.click(screen.getByRole('button', { name: 'Devolver al bot' }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Devolver al bot' }).at(-1))
    expect(await screen.findByText('Conversación no encontrada')).toBeInTheDocument()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('tomar el control no abre diálogo; si falla, lo dice', async () => {
    patch.mockRejectedValue({})
    renderToggle({ botEnabled: true })
    fireEvent.click(screen.getByRole('button', { name: 'Tomar el control' }))
    expect(await screen.findByText('No se pudo cambiar quién atiende la conversación')).toBeInTheDocument()
    expect(patch).toHaveBeenCalledWith('/whatsapp/conversations/3/bot', { botEnabled: false })
  })
})
