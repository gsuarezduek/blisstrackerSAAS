import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'

const get = vi.fn()
vi.mock('../../api/client', () => ({ default: { get: (...a) => get(...a), post: vi.fn(), delete: vi.fn() } }))

import MovementsTab from '../../components/finanzas/MovementsTab'
import { needsIntegratedTotal, usdMonths, integratedTotal } from '../../components/finanzas/integratedTotal'

const mov = (id, amount, currency, date) => ({ id, amount: String(amount), date: `${date}T12:00:00.000Z`, account: { currency, name: currency }, category: { name: 'Servicios' } })

const DEC = { rate: '1675.79', days: 19, from: '2026-12-01', to: '2026-12-19', partial: true, estimatedFrom: null }
const NOV = { rate: '1617', days: 30, from: '2026-11-01', to: '2026-11-30', partial: false, estimatedFrom: null }

describe('integratedTotal', () => {
  const movements = [mov(1, 1000, 'ARS', '2026-12-05'), mov(2, 10, 'USD', '2026-12-10'), mov(3, 20, 'USD', '2026-11-30'), mov(4, '0.01', 'BTC', '2026-12-01')]

  it('solo aplica si el período mezcla pesos y dólares', () => {
    expect(needsIntegratedTotal(movements)).toBe(true)
    expect(needsIntegratedTotal([mov(1, 1, 'ARS', '2026-12-01')])).toBe(false)
    expect(needsIntegratedTotal([mov(1, 1, 'USD', '2026-12-01'), mov(2, 1, 'BTC', '2026-12-01')])).toBe(false)
    expect(needsIntegratedTotal(null)).toBe(false)
  })

  it('pide la cotización de los meses con dólares, sin repetir', () => {
    expect(usdMonths([...movements, mov(5, 1, 'USD', '2026-12-20')])).toEqual(['2026-11', '2026-12'])
  })

  it('cada dólar va al blue promedio de su mes; BTC queda afuera y se avisa', () => {
    const out = integratedTotal(movements, { '2026-12': DEC, '2026-11': NOV })
    expect(out.total).toBeCloseTo(1000 + 10 * 1675.79 + 20 * 1617, 6)
    expect(out.months.map(m => m.month)).toEqual(['2026-11', '2026-12'])
    expect(out.missing).toEqual([])
    expect(out.excluded).toEqual(['BTC'])
  })

  it('si falta la cotización de un mes no hay total', () => {
    const out = integratedTotal(movements, { '2026-12': DEC })
    expect(out.total).toBeNull()
    expect(out.missing).toEqual(['2026-11'])
  })
})

describe('MovementsTab — total integrado', () => {
  beforeEach(() => get.mockReset())

  function mockApi(movements, rates) {
    get.mockImplementation(url => {
      if (url === '/finanzas/movements') return Promise.resolve({ data: movements })
      if (url === '/finanzas/first-month') return Promise.resolve({ data: { month: null } })
      if (url === '/finanzas/dollar-rates') return rates instanceof Error ? Promise.reject(rates) : Promise.resolve({ data: { kind: 'blue', rates } })
      return Promise.resolve({ data: [] })
    })
  }
  const renderTab = () => render(<MovementsTab type="expense" accounts={[]} categories={[]} items={[]} taxes={[]} refreshKey={0} />)

  it('pesos + dólares: muestra el integrado en pesos con el blue del mes', async () => {
    mockApi([mov(1, 100000, 'ARS', '2026-12-05'), mov(2, 100, 'USD', '2026-12-10')], { '2026-12': DEC })
    renderTab()
    expect(await screen.findByText(/Integrado en pesos: \$\s?267\.579/)).toBeTruthy()
    expect(screen.getByText(/USD al blue promedio de dic 2026 \(lo que va del mes\)/)).toBeTruthy()
    expect(get).toHaveBeenCalledWith('/finanzas/dollar-rates', { params: { months: '2026-12' } })
  })

  it('una sola moneda: no pide cotización ni muestra integrado', async () => {
    mockApi([mov(1, 100000, 'ARS', '2026-12-05')], {})
    renderTab()
    await waitFor(() => expect(screen.getByText('1 movimiento')).toBeTruthy())
    expect(screen.queryByText(/Integrado en pesos/)).toBeNull()
    expect(get).not.toHaveBeenCalledWith('/finanzas/dollar-rates', expect.anything())
  })

  it('si la cotización no responde lo avisa y deja los totales por moneda', async () => {
    mockApi([mov(1, 100000, 'ARS', '2026-12-05'), mov(2, 100, 'USD', '2026-12-10')], new Error('red'))
    renderTab()
    expect(await screen.findByText(/No se pudo obtener la cotización del dólar blue/)).toBeTruthy()
    expect(screen.queryByText(/Integrado en pesos:/)).toBeNull()
  })
})
