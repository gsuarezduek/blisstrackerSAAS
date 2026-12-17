/**
 * Con un pago atrasado (past_due) la pantalla ofrecía "Reactivar suscripción", que abría
 * un checkout nuevo: pagarlo dejaba dos suscripciones cobrándose. Ahora el botón dice
 * "Pagar lo pendiente" y el backend devuelve el link de la factura o del portal.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('../../api/client', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { name: 'Ana' } }) }))
vi.mock('../../components/Navbar', () => ({ default: () => null }))
import api from '../../api/client'
import Billing from '../../pages/Billing'

function mount(status, subscription) {
  api.get.mockImplementation((url) => Promise.resolve(url === '/billing/status'
    ? { data: { status, isAdmin: true, seats: 3, freeSeatLimit: 2, subscription } }
    : { data: [] }))
  render(<MemoryRouter><Billing /></MemoryRouter>)
}

beforeEach(() => { vi.clearAllMocks() })

describe('Facturación: botón principal', () => {
  test('pago atrasado con suscripción: "Pagar lo pendiente" y redirige al link que devuelve el backend', async () => {
    api.post.mockResolvedValue({ data: { url: 'https://invoice.stripe.test/in_1', existing: true, action: 'pay_invoice' } })
    const href = vi.spyOn(window, 'location', 'get').mockReturnValue({ href: '' })
    mount('past_due', { stripeSubId: 'sub_1', status: 'past_due', seats: 3 })

    const button = await screen.findByRole('button', { name: 'Pagar lo pendiente' })
    expect(screen.queryByRole('button', { name: 'Reactivar suscripción' })).toBeNull()
    fireEvent.click(button)
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/billing/checkout'))
    href.mockRestore()
  })

  test('suscripción cancelada: "Reactivar suscripción"', async () => {
    mount('cancelled', { stripeSubId: 'sub_1', status: 'cancelled', seats: 3 })
    expect(await screen.findByRole('button', { name: 'Reactivar suscripción' })).toBeInTheDocument()
  })

  test('Pro cancelado y ya en Gratis: muestra plan Gratis y ofrece reactivar, sin datos de la suscripción vieja', async () => {
    mount('active', { stripeSubId: 'sub_1', status: 'cancelled', seats: 3, periodEnd: '2026-11-01' })
    expect(await screen.findByText('Gratis')).toBeInTheDocument()
    expect(screen.getByText(/plan Gratis/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reactivar suscripción' })).toBeInTheDocument()
    expect(screen.queryByText('Próxima facturación')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Gestionar suscripción' })).toBeNull()
  })

  test('nunca tuvo suscripción: "Activar plan Pro"', async () => {
    mount('past_due', null)
    expect(await screen.findByRole('button', { name: 'Activar plan Pro' })).toBeInTheDocument()
  })

  test('por encima del límite gratis: ofrece también desactivar usuarios (se permite con el pago pendiente)', async () => {
    mount('past_due', { stripeSubId: 'sub_1', status: 'cancelled', seats: 3 })
    const link = await screen.findByRole('link', { name: 'Admin → Equipo' })
    expect(link).toHaveAttribute('href', '/admin?tab=team')
    expect(screen.getByText(/hasta quedar en 2 para volver al plan Gratis/)).toBeInTheDocument()
  })
})
