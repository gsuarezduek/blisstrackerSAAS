/**
 * Auditoría 7.5 — el botón flotante de juegos ya no pide `/gamification/active`
 * cada minuto: se entera por socket (`gamification:changed`) cuando un admin cambia
 * algo, y el polling queda cada 5 minutos como red.
 */
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act } from '@testing-library/react'

const handlers = {}
const fakeSocket = {
  on: vi.fn((event, fn) => { handlers[event] = fn }),
  off: vi.fn((event) => { delete handlers[event] }),
}
vi.mock('../../lib/socket', () => ({ connectSocket: () => fakeSocket }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: AUTH_USER }) }))
vi.mock('../../hooks/useFeatureFlag', () => ({ useFeatureFlag: () => ({ enabled: true }) }))
const get = vi.fn()
vi.mock('../../api/client', () => ({ default: { get: (...a) => get(...a) } }))

const AUTH_USER = { id: 1 }

let mod
beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.resetModules() // el hook guarda caché e intervalo a nivel de módulo
  mod = await import('../../hooks/useActiveGames')
  get.mockReset()
  fakeSocket.on.mockClear()
  fakeSocket.off.mockClear()
  get.mockResolvedValue({ data: { games: [{ id: 5, isNew: false }] } })
})
afterEach(() => { vi.useRealTimers() })

function Probe() { mod.default(); return null }

describe('useActiveGames', () => {
  test('el polling es cada 5 minutos, no cada minuto', async () => {
    render(<Probe />)
    await act(async () => {})
    expect(get).toHaveBeenCalledTimes(1)

    await act(async () => { vi.advanceTimersByTime(60 * 1000) })
    expect(get).toHaveBeenCalledTimes(1)

    await act(async () => { vi.advanceTimersByTime(mod.POLL_MS) })
    expect(get).toHaveBeenCalledTimes(2)
  })

  test('gamification:changed vuelve a pedir en el acto', async () => {
    render(<Probe />)
    await act(async () => {})
    expect(get).toHaveBeenCalledTimes(1)

    await act(async () => { handlers['gamification:changed']({ gameId: 5 }) })
    expect(get).toHaveBeenCalledTimes(2)
  })

  test('varios componentes montados comparten un solo listener', async () => {
    render(<><Probe /><Probe /></>)
    await act(async () => {})
    expect(fakeSocket.on.mock.calls.filter(([e]) => e === 'gamification:changed')).toHaveLength(1)
  })

  test('al desmontar el último, deja de escuchar el socket', async () => {
    const view = render(<Probe />)
    await act(async () => {})
    view.unmount()
    expect(fakeSocket.off).toHaveBeenCalledWith('gamification:changed', expect.any(Function))
  })
})
