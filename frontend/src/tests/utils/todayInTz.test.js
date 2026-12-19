/**
 * `new Date().toISOString().slice(0, 10)` da la fecha en UTC: desde las 21:00 de
 * Argentina ya es mañana, y los formularios de Finanzas proponían esa fecha.
 */
import { describe, test, expect, vi, afterEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { todayInTz, dateInTz, addDaysYMD, addMonthsYMD, DEFAULT_TZ } from '../../utils/todayInTz'
import { todayAR } from '../../components/marketing/networks/format'
import { todayStr } from '../../components/marketing/web/webTabHelpers'

vi.mock('../../context/WorkspaceContext', () => ({ useWorkspace: vi.fn() }))
import { useWorkspace } from '../../context/WorkspaceContext'
import useWorkspaceToday from '../../hooks/useWorkspaceToday'

// 21:30 del 19/12 en Argentina = 00:30 del 20/12 en UTC.
const NIGHT_AR = new Date('2026-12-20T00:30:00Z')

afterEach(() => vi.useRealTimers())

describe('todayInTz', () => {
  test('a las 21:30 de Argentina sigue siendo hoy, no mañana', () => {
    expect(NIGHT_AR.toISOString().slice(0, 10)).toBe('2026-12-20') // el error de antes
    expect(todayInTz('America/Argentina/Buenos_Aires', NIGHT_AR)).toBe('2026-12-19')
  })

  test('respeta la zona del workspace', () => {
    expect(todayInTz('Europe/Madrid', NIGHT_AR)).toBe('2026-12-20')
    expect(todayInTz('America/Mexico_City', NIGHT_AR)).toBe('2026-12-19')
  })

  test('zona vacía o inválida: Argentina', () => {
    expect(todayInTz(undefined, NIGHT_AR)).toBe('2026-12-19')
    expect(todayInTz('No/Existe', NIGHT_AR)).toBe('2026-12-19')
    expect(dateInTz(NIGHT_AR, '')).toBe(todayInTz(DEFAULT_TZ, NIGHT_AR))
  })

  test('sumar días y meses sin pasar por la zona del navegador', () => {
    expect(addDaysYMD('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDaysYMD('2026-03-01', -1)).toBe('2026-02-28')
    expect(addMonthsYMD('2026-12-19', -5)).toBe('2026-07-19')
  })
})

describe('los "hoy" que se reemplazaron', () => {
  test('useWorkspaceToday usa la zona del workspace', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NIGHT_AR)
    useWorkspace.mockReturnValue({ workspace: { timezone: 'America/Argentina/Buenos_Aires' } })
    expect(renderHook(() => useWorkspaceToday()).result.current).toBe('2026-12-19')
    useWorkspace.mockReturnValue(null) // sin provider (tests, páginas sueltas)
    expect(renderHook(() => useWorkspaceToday()).result.current).toBe('2026-12-19')
  })

  test('todayAR (redes) y todayStr (Web) ya no dan mañana a la noche', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NIGHT_AR)
    expect(todayAR()).toBe('2026-12-19')
    expect(todayStr()).toBe('2026-12-19')
  })
})
