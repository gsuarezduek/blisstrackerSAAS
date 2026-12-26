import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import DatosTab from '../../components/eos/DatosTab'
import api from '../../api/client'

vi.mock('../../api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } }))
vi.mock('../../components/eos/datos/CurrentPeriodPanel', () => ({
  CurrentPeriodPanel: ({ metrics }) => <div data-testid="panel">{metrics.map(m => m.name).join(',')}</div>,
  MonthNotesPanel: () => null,
}))

const metric = (id, name, archivedAt = null) => ({ id, name, archivedAt, ownerId: null, goal: null, lowerIsBetter: false, unit: null, frequency: 'weekly', autoKey: null, order: id })

beforeEach(() => {
  vi.clearAllMocks()
  api.get.mockResolvedValue({ data: { members: [], entriesMap: {}, autoCatalog: [], metrics: [metric(1, 'Leads'), metric(2, 'Errores', '2026-12-26T12:00:00Z')] } })
})

describe('DatosTab — archivadas', () => {
  it('la archivada no está en el panel y se restaura desde Archivadas', async () => {
    api.patch.mockResolvedValue({ data: metric(2, 'Errores') })
    render(<DatosTab />)
    expect(await screen.findByTestId('panel')).toHaveTextContent(/^Leads$/)
    fireEvent.click(screen.getByText('Archivadas (1)'))
    fireEvent.click(screen.getByLabelText('Restaurar Errores'))
    await waitFor(() => expect(screen.getByTestId('panel')).toHaveTextContent('Leads,Errores'))
    expect(api.patch).toHaveBeenCalledWith('/eos/scorecard/2', { archived: false })
    expect(screen.queryByText(/Archivadas/)).toBeNull()
  })

  it('archiva desde el Histórico, y si falla lo dice y la deja', async () => {
    api.patch.mockRejectedValueOnce({ response: { data: { error: 'Sin permiso' } } })
    api.patch.mockResolvedValueOnce({ data: metric(1, 'Leads', '2026-12-26T12:00:00Z') })
    render(<DatosTab />)
    await screen.findByTestId('panel')
    fireEvent.click(screen.getByText('Histórico'))
    fireEvent.click(screen.getByLabelText('Archivar Leads'))
    expect(await screen.findByText('Sin permiso')).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Archivar Leads'))
    expect(await screen.findByText('Archivadas (2)')).toBeInTheDocument()
  })
})
