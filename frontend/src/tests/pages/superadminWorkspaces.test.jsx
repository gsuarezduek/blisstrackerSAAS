// SuperAdmin → Workspaces: tabla con encabezados ordenables y último ingreso.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { SectionWorkspaces } from '../../pages/superadmin/workspaces'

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
})
