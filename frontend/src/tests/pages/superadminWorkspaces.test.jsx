// SuperAdmin → Workspaces: tabla con encabezados ordenables y último ingreso.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { SectionWorkspaces } from '../../pages/superadmin/workspaces'
import api from '../../api/client'

vi.mock('../../api/client', () => ({ default: { get: vi.fn() } }))

const ws = (id, name, extra = {}) => ({
  id, name, slug: name.toLowerCase(), status: 'active',
  createdAt: '2026-01-0' + id + 'T12:00:00Z', lastLoginAt: null,
  memberCount: 1, projectCount: 0, monthlyTokenUsed: 0, monthlyTokenLimit: 1000000,
  storageUsedBytes: 0, storageLimitMb: 20480, ...extra,
})

const data = [
  ws(1, 'Beta',  { memberCount: 5, lastLoginAt: '2026-11-01T10:00:00Z' }),
  ws(2, 'Alfa',  { memberCount: 2 }),
  ws(3, 'Gamma', { memberCount: 9, lastLoginAt: '2026-12-01T10:00:00Z' }),
]

const names = () => screen.getAllByRole('row').slice(1).map(r => within(r).getAllByRole('cell')[0].querySelector('p').textContent)

beforeEach(() => {
  api.get.mockResolvedValue({ data: { enabled: false, days: 60, graceDays: 30, retentionDays: 180, retentionOk: true } })
})

describe('SectionWorkspaces', () => {
  it('arranca por fecha de creación, más nuevo primero', () => {
    render(<SectionWorkspaces workspaces={data} loading={false} onSelectWorkspace={vi.fn()} />)
    expect(names()).toEqual(['Gamma', 'Alfa', 'Beta'])
  })

  it('ordena por nombre y por miembros, y alterna la dirección', () => {
    render(<SectionWorkspaces workspaces={data} loading={false} onSelectWorkspace={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /Workspace/ }))
    expect(names()).toEqual(['Alfa', 'Beta', 'Gamma'])
    fireEvent.click(screen.getByRole('button', { name: /Miembros/ }))
    expect(names()).toEqual(['Gamma', 'Beta', 'Alfa'])
    fireEvent.click(screen.getByRole('button', { name: /Miembros/ }))
    expect(names()).toEqual(['Alfa', 'Beta', 'Gamma'])
  })

  it('los que nunca entraron quedan al final en las dos direcciones', () => {
    render(<SectionWorkspaces workspaces={data} loading={false} onSelectWorkspace={vi.fn()} />)
    const btn = screen.getByRole('button', { name: /Último ingreso/ })
    fireEvent.click(btn)
    expect(names()).toEqual(['Gamma', 'Beta', 'Alfa'])
    fireEvent.click(btn)
    expect(names()).toEqual(['Beta', 'Gamma', 'Alfa'])
    expect(screen.getByText('nunca')).toBeInTheDocument()
  })

  it('filtra los programados para eliminar y los que se marcarían, con su badge', async () => {
    const withState = [
      { ...data[0], deletion: { reason: 'inactivity', scheduledAt: '2027-01-04T13:00:00Z' } },
      { ...data[1], inactivity: { eligible: true, inactiveDays: 75, exempt: null } },
      data[2],
    ]
    render(<SectionWorkspaces workspaces={withState} loading={false} onSelectWorkspace={vi.fn()} />)
    // Aviso: apagado, con la cuenta de los que se marcarían.
    expect(await screen.findByText(/Borrado automático por inactividad: apagado/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /^Para eliminar/ }))
    expect(names()).toEqual(['Beta'])
    expect(screen.getByText(/Se elimina el/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /^Se marcarían/ }))
    expect(names()).toEqual(['Alfa'])
    expect(screen.getByText('Inactivo · 75 d')).toBeInTheDocument()
  })

  it('avisa si la retención de logins frena el barrido', async () => {
    api.get.mockResolvedValue({ data: { enabled: true, days: 60, graceDays: 30, retentionDays: 45, retentionOk: false } })
    render(<SectionWorkspaces workspaces={data} loading={false} onSelectWorkspace={vi.fn()} />)
    expect(await screen.findByText(/no corre: el historial de logins se guarda 45 días/)).toBeInTheDocument()
  })
})
