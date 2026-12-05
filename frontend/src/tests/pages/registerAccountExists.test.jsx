/**
 * Registro con un email que ya tiene cuenta. El backend no acepta la contraseña de
 * una cuenta existente (saltearía el 2FA del login) y responde 409 ACCOUNT_EXISTS.
 * Si el chequeo previo de /auth/check-email no llegó a avisar, la pantalla tiene que
 * mostrar el mismo aviso de "iniciá sesión", no un error suelto.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import Register from '../../pages/Register'

vi.mock('../../api/client', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../../lib/analytics', () => ({ trackEvent: vi.fn() }))
vi.mock('../../utils/authHandoff', () => ({ handoffUrl: vi.fn() }))

import api from '../../api/client'

beforeEach(() => {
  vi.clearAllMocks()
  // El chequeo previo dice que el email está libre (por ejemplo, falló o llegó tarde).
  api.get.mockImplementation(async (url) => {
    if (url.startsWith('/auth/check-email')) return { data: { exists: false } }
    if (url.startsWith('/workspaces/check-slug')) return { data: { available: true } }
    return { data: {} }
  })
})

describe('Registro — cuenta existente', () => {
  test('con 409 ACCOUNT_EXISTS muestra "iniciá sesión" y esconde la contraseña', async () => {
    api.post.mockRejectedValue({ response: { status: 409, data: { code: 'ACCOUNT_EXISTS', error: 'Ya existe una cuenta con ese email. Iniciá sesión para crear otro workspace.' } } })
    render(<MemoryRouter><Register /></MemoryRouter>)

    fireEvent.change(screen.getByPlaceholderText('Mi Empresa'), { target: { value: 'Mi Agencia' } })
    fireEvent.change(screen.getByPlaceholderText('Ana García'), { target: { value: 'Ana' } })
    fireEvent.change(screen.getByPlaceholderText('ana@mi-empresa.com'), { target: { value: 'ana@test.com' } })
    fireEvent.change(screen.getByPlaceholderText('••••••••'), { target: { value: 'Segura12345' } })
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.submit(screen.getByPlaceholderText('Mi Empresa').closest('form'))

    await waitFor(() => expect(screen.getByText('Este email ya tiene una cuenta en BlissTracker.')).toBeInTheDocument())
    expect(screen.getByRole('link', { name: /Ir a iniciar sesión/ })).toHaveAttribute('href', '/login')
    expect(screen.queryByPlaceholderText('••••••••')).not.toBeInTheDocument()
    expect(api.post).toHaveBeenCalledWith('/workspaces', expect.objectContaining({ ownerEmail: 'ana@test.com' }))
  })

  test('otro error se muestra tal cual', async () => {
    api.post.mockRejectedValue({ response: { status: 400, data: { error: 'La contraseña es muy corta' } } })
    render(<MemoryRouter><Register /></MemoryRouter>)
    fireEvent.change(screen.getByPlaceholderText('Mi Empresa'), { target: { value: 'Mi Agencia' } })
    fireEvent.change(screen.getByPlaceholderText('Ana García'), { target: { value: 'Ana' } })
    fireEvent.change(screen.getByPlaceholderText('ana@mi-empresa.com'), { target: { value: 'ana@test.com' } })
    fireEvent.change(screen.getByPlaceholderText('••••••••'), { target: { value: 'x' } })
    fireEvent.submit(screen.getByPlaceholderText('Mi Empresa').closest('form'))
    expect(await screen.findByText('La contraseña es muy corta')).toBeInTheDocument()
  })
})
