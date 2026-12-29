/**
 * Seguimiento de propuestas (Ventas): estado en la ficha, pedir responsable al pasar a
 * Propuesta, archivar marcando Perdido y la sección de Configuración.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../../api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } }))
import api from '../../api/client'
import ProposalFollowupStatus from '../../components/ventas/ProposalFollowupStatus'
import ConfiguracionSeguimiento from '../../components/ventas/ConfiguracionSeguimiento'
import ReasonModal from '../../components/ventas/ReasonModal'
import PipelineTab from '../../components/ventas/PipelineTab'

beforeEach(() => vi.resetAllMocks())

const daysAgo = n => new Date(Date.now() - n * 86400000 - 1000).toISOString()

describe('ProposalFollowupStatus', () => {
  const lead = { id: 4, status: 'propuesta', proposalFollowupStartedAt: daysAgo(9), proposalRepliedAt: null }

  test('muestra los días sin respuesta y "Respondió" corta el seguimiento', async () => {
    api.patch.mockResolvedValue({})
    const onChanged = vi.fn()
    render(<ProposalFollowupStatus lead={lead} onChanged={onChanged} />)
    expect(screen.getByText('Sin respuesta hace 9 días')).toBeTruthy()
    fireEvent.click(screen.getByText('Respondió'))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(api.patch).toHaveBeenCalledWith('/ventas/leads/4/followup', { replied: true })
  })

  test('si ya respondió, ofrece retomar', async () => {
    api.patch.mockResolvedValue({})
    render(<ProposalFollowupStatus lead={{ ...lead, proposalRepliedAt: daysAgo(1) }} onChanged={vi.fn()} />)
    fireEvent.click(screen.getByText('Retomar'))
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/ventas/leads/4/followup', { replied: false }))
  })

  test('dice cuándo se cierra solo y deja dar más tiempo', async () => {
    api.post.mockResolvedValue({})
    const onChanged = vi.fn()
    render(<ProposalFollowupStatus lead={{ ...lead, proposalClose: { date: '2027-01-28', waitingFor: null } }} onChanged={onChanged} />)
    expect(screen.getByText(/se archiva el 28 de enero/)).toBeTruthy()
    fireEvent.click(screen.getByText('Dar 15 días más'))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(api.post).toHaveBeenCalledWith('/ventas/leads/4/followup/extend')
  })

  test('si algo frena el cierre lo explica, sin ofrecer más tiempo', () => {
    const proposalClose = { date: '2027-01-28', waitingFor: 'followup' }
    render(<ProposalFollowupStatus lead={{ ...lead, proposalClose }} onChanged={vi.fn()} />)
    expect(screen.getByText(/hasta que resuelvas el seguimiento vencido/)).toBeTruthy()
    expect(screen.queryByText('Dar 15 días más')).toBeNull()
  })

  test('no aparece fuera de Propuesta ni sin seguimiento', () => {
    const { container, rerender } = render(<ProposalFollowupStatus lead={{ ...lead, status: 'reunion' }} />)
    expect(container.innerHTML).toBe('')
    rerender(<ProposalFollowupStatus lead={{ ...lead, proposalFollowupStartedAt: null }} />)
    expect(container.innerHTML).toBe('')
  })
})

describe('ReasonModal con casilla', () => {
  const option = { label: 'Marcarlo también como Perdido', defaultChecked: true }

  test('viene con "Sin respuesta" y la casilla tildada', () => {
    const onConfirm = vi.fn()
    render(<ReasonModal open required={false} initialReason="Sin respuesta" option={option} confirmLabel="Archivar" onConfirm={onConfirm} onCancel={vi.fn()} />)
    fireEvent.click(screen.getByText('Archivar'))
    expect(onConfirm).toHaveBeenCalledWith('Sin respuesta', true)
  })

  test('tildada exige motivo; destildada no', () => {
    const onConfirm = vi.fn()
    render(<ReasonModal open required={false} option={option} confirmLabel="Archivar" onConfirm={onConfirm} onCancel={vi.fn()} />)
    expect(screen.getByText('Archivar').disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByText('Archivar'))
    expect(onConfirm).toHaveBeenCalledWith(null, false)
  })
})

describe('PipelineTab', () => {
  test('arrastrar a Propuesta sin responsable pide uno y reintenta', async () => {
    api.get.mockImplementation(async url => ({
      data: url === '/ventas/team' ? [{ id: 8, name: 'Josefina' }] : [{ id: 1, status: 'reunion', company: { name: 'Acme' } }],
    }))
    api.patch.mockRejectedValueOnce({ response: { data: { code: 'OWNER_REQUIRED', error: 'x' } } }).mockResolvedValue({})
    render(<PipelineTab onOpenLead={vi.fn()} />)
    fireEvent.dragStart((await screen.findByText('Acme')).closest('[draggable]'))
    fireEvent.drop(screen.getByText('Propuesta'))
    await screen.findByText('Josefina')
    fireEvent.change(screen.getByLabelText('Responsable'), { target: { value: '8' } })
    fireEvent.click(screen.getByText('Pasar a Propuesta'))
    await waitFor(() => expect(api.patch).toHaveBeenLastCalledWith('/ventas/leads/1/status', { status: 'propuesta', ownerId: 8 }))
    await waitFor(() => expect(screen.queryByText('¿Quién sigue esta propuesta?')).toBeNull())
  })
})

describe('ConfiguracionSeguimiento', () => {
  test('prende el seguimiento con 7 y 14 y cuenta qué arrancó', async () => {
    api.get.mockResolvedValue({ data: { enabled: false, days: [7, 14], closeDay: 30, hasTasksProject: false } })
    api.put.mockResolvedValue({ data: { enabled: true, days: [7, 14], started: 3, withoutOwner: 1 } })
    render(<ConfiguracionSeguimiento />)
    fireEvent.click(await screen.findByLabelText('Crear los seguimientos automáticamente'))
    expect(screen.getByText(/No hay un proyecto para las tareas de Ventas/)).toBeTruthy()
    fireEvent.click(screen.getByText('Guardar'))
    await screen.findByText(/Arrancaron hoy 3 leads.*1 no tiene responsable/)
    expect(api.put).toHaveBeenCalledWith('/ventas/proposal-followup', { enabled: true, days: [7, 14], closeDay: 30 })
  })

  test('el cierre se puede cambiar o apagar, y deja aire después del último seguimiento', async () => {
    api.get.mockResolvedValue({ data: { enabled: true, days: [7, 14], closeDay: 30, hasTasksProject: true } })
    api.put.mockResolvedValue({ data: { enabled: true, days: [7, 14], closeDay: null, started: 0, withoutOwner: 0 } })
    render(<ConfiguracionSeguimiento />)
    fireEvent.change(await screen.findByLabelText('Cierre automático, en días'), { target: { value: '20' } })
    expect(screen.getByText(/El cierre va entre el día 21 y el 180/)).toBeTruthy()
    expect(screen.getByText('Guardar').disabled).toBe(true)
    fireEvent.click(screen.getByLabelText('Cerrar solos los leads que no responden'))
    fireEvent.click(screen.getByText('Guardar'))
    await screen.findByText('Guardado.')
    expect(api.put).toHaveBeenCalledWith('/ventas/proposal-followup', { enabled: true, days: [7, 14], closeDay: null })
  })

  test('un día vacío no se puede guardar', async () => {
    api.get.mockResolvedValue({ data: { enabled: true, days: [7, 14], hasTasksProject: true } })
    render(<ConfiguracionSeguimiento />)
    fireEvent.change(await screen.findByLabelText('Seguimiento 2, en días'), { target: { value: '' } })
    expect(screen.getByText('Guardar').disabled).toBe(true)
  })
})
