import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import CanibalizacionTab from '../../components/marketing/CanibalizacionTab'

vi.mock('../../api/client', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))

import api from '../../api/client'

// Tope del polling (auditoría 8.4): un análisis que el servidor dejó cortado queda
// en "running" hasta que el barrido del backend lo pasa a "failed". La pestaña no
// puede consultar cada 3 s para siempre: a los 10 min deja de preguntar y avisa.
describe('CanibalizacionTab — tope del polling', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    api.get.mockImplementation(url => {
      if (url.includes('/cannibal/brand-terms')) return Promise.resolve({ data: { suggestions: [] } })
      if (url.includes('/cannibal?')) {
        return Promise.resolve({ data: { reports: [{ id: 7, status: 'running', dateRange: '90d', createdAt: new Date().toISOString() }] } })
      }
      return Promise.resolve({ data: { id: 7, status: 'running' } })
    })
  })
  afterEach(() => vi.useRealTimers())

  const pollCalls = () => api.get.mock.calls.filter(([u]) => u.endsWith('/cannibal/7')).length

  it('deja de consultar pasados los 10 minutos y lo dice', async () => {
    render(<CanibalizacionTab projectId={2} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(pollCalls()).toBeGreaterThan(0)
    expect(screen.queryByText(/tardando más de lo esperado/)).not.toBeInTheDocument()

    await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000) })
    expect(screen.getByText(/tardando más de lo esperado/)).toBeInTheDocument()

    const after = pollCalls()
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000) })
    expect(pollCalls()).toBe(after)
  })

  it('si termina antes del tope, no hay aviso', async () => {
    let n = 0
    api.get.mockImplementation(url => {
      if (url.includes('/cannibal/brand-terms')) return Promise.resolve({ data: { suggestions: [] } })
      if (url.includes('/cannibal?')) return Promise.resolve({ data: { reports: [{ id: 7, status: 'running' }] } })
      n++
      return Promise.resolve({ data: { id: 7, status: n >= 2 ? 'failed' : 'running', conflicts: [] } })
    })
    render(<CanibalizacionTab projectId={2} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(20 * 60_000) })
    expect(screen.queryByText(/tardando más de lo esperado/)).not.toBeInTheDocument()
    expect(n).toBe(2)
  })
})
