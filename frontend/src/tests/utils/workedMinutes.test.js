import { describe, it, expect } from 'vitest'
import { activeMinutes, completedMinutes, SESSION_CAP_MINUTES } from '../../utils/format'

// Espejo de la fórmula única del backend (lib/timeMetrics.js `taskMins`): mismos
// casos que backend/tests/unit/workedMinutesRule.test.js. Si uno cambia, el otro también.
const at = s => `${s}Z`
const sess = (start, end, extra = {}) => ({ startedAt: at(start), endedAt: end ? at(end) : null, reviewedAt: null, ...extra })

describe('minutos trabajados: desde el 1/12/2026, sesiones con tope por sesión', () => {
  it('6 h por día durante 3 días son 18 h, no 8', () => {
    const t = {
      status: 'COMPLETED', startedAt: at('2026-12-08T12:00:00'), completedAt: at('2026-12-10T18:00:00'), pausedMinutes: 0,
      sessions: [sess('2026-12-08T12:00:00', '2026-12-08T18:00:00'), sess('2026-12-09T12:00:00', '2026-12-09T18:00:00'), sess('2026-12-10T12:00:00', '2026-12-10T18:00:00')],
    }
    expect(completedMinutes(t)).toBe(18 * 60)
    expect(activeMinutes(t)).toBe(18 * 60)
  })

  it('una sesión olvidada abierta cuenta como mucho 10 h; revisada, cuenta tal cual', () => {
    const t = { status: 'COMPLETED', completedAt: at('2026-12-11T03:00:00'), sessions: [sess('2026-12-10T13:00:00', '2026-12-11T03:00:00')] }
    expect(completedMinutes(t)).toBe(SESSION_CAP_MINUTES)
    t.sessions[0].reviewedAt = at('2026-12-11T12:00:00')
    expect(completedMinutes(t)).toBe(14 * 60)
  })

  it('la sesión abierta cuenta hasta ahora solo si la tarea está en curso', () => {
    const now = new Date(at('2026-12-10T15:30:00')).getTime()
    const sessions = [sess('2026-12-10T12:00:00', '2026-12-10T13:00:00'), sess('2026-12-10T15:00:00', null)]
    expect(activeMinutes({ status: 'IN_PROGRESS', sessions }, now)).toBe(90)
    expect(activeMinutes({ status: 'PAUSED', sessions }, now)).toBe(60)
  })

  it('la duración editada manda en una completada, pero no en una reabierta', () => {
    const sessions = [sess('2026-12-10T12:00:00', '2026-12-10T13:00:00')]
    expect(completedMinutes({ status: 'COMPLETED', completedAt: at('2026-12-10T13:00:00'), minutesOverride: 15, sessions })).toBe(15)
    const now = new Date(at('2026-12-10T14:30:00')).getTime()
    expect(activeMinutes({ status: 'IN_PROGRESS', minutesOverride: 15, sessions: [...sessions, sess('2026-12-10T14:00:00', null)] }, now)).toBe(90)
  })
})

describe('meses cerrados: lo completado antes del 1/12/2026 no cambia', () => {
  it('sigue con la fórmula vieja (inicio → fin − pausas, tope 8 h por tarea)', () => {
    const t = {
      status: 'COMPLETED', startedAt: at('2026-11-10T12:00:00'), completedAt: at('2026-11-12T18:00:00'), pausedMinutes: 2 * 24 * 60 - 12 * 60,
      sessions: [sess('2026-11-10T12:00:00', '2026-11-10T18:00:00'), sess('2026-11-11T12:00:00', '2026-11-11T18:00:00'), sess('2026-11-12T12:00:00', '2026-11-12T18:00:00')],
    }
    expect(completedMinutes(t)).toBe(480)
    expect(activeMinutes(t)).toBe(480) // una completada no "corre hasta ahora"
  })

  it('una tarea sin sesiones (datos viejos) usa la fórmula vieja', () => {
    expect(completedMinutes({ status: 'COMPLETED', startedAt: at('2026-12-10T12:00:00'), completedAt: at('2026-12-10T14:00:00'), pausedMinutes: 30, sessions: [] })).toBe(90)
  })
})
