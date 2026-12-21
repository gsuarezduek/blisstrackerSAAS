/**
 * La única fórmula de minutos trabajados (lib/timeMetrics.js `taskMins`), Fase 5.
 * Antes había cuatro, y la de Reportes ponía un tope de 8 h a TODA la tarea:
 * 6 h por día durante 3 días daban 8 h.
 */
const { taskMins, sessionMinutes, SESSION_CAP_MINUTES } = require('../../src/lib/timeMetrics')
const { taskWorkedMinutes } = require('../../src/lib/taskTime')

const at = s => new Date(`${s}Z`)
const sess = (start, end, extra = {}) => ({ startedAt: at(start), endedAt: end ? at(end) : null, reviewedAt: null, ...extra })

describe('desde el 1/12/2026: suma de sesiones con tope por sesión', () => {
  it('6 h por día durante 3 días son 18 h, no 8', () => {
    const t = {
      status: 'COMPLETED', startedAt: at('2026-12-08T12:00:00'), completedAt: at('2026-12-10T18:00:00'), pausedMinutes: 0,
      sessions: [sess('2026-12-08T12:00:00', '2026-12-08T18:00:00'), sess('2026-12-09T12:00:00', '2026-12-09T18:00:00'), sess('2026-12-10T12:00:00', '2026-12-10T18:00:00')],
    }
    expect(taskMins(t)).toBe(18 * 60)
  })

  it('una sesión olvidada abierta cuenta como mucho 10 h', () => {
    const t = { status: 'COMPLETED', completedAt: at('2026-12-11T03:00:00'), sessions: [sess('2026-12-10T13:00:00', '2026-12-11T03:00:00')] }
    expect(taskMins(t)).toBe(SESSION_CAP_MINUTES)
  })

  it('si la persona la revisó, cuenta tal cual (sin tope)', () => {
    const t = { status: 'COMPLETED', completedAt: at('2026-12-11T03:00:00'), sessions: [sess('2026-12-10T13:00:00', '2026-12-11T03:00:00', { reviewedAt: at('2026-12-11T12:00:00') })] }
    expect(taskMins(t)).toBe(14 * 60)
  })

  it('la sesión abierta cuenta hasta ahora solo si la tarea está en curso', () => {
    const now = at('2026-12-10T15:30:00').getTime()
    const sessions = [sess('2026-12-10T12:00:00', '2026-12-10T13:00:00'), sess('2026-12-10T15:00:00', null)]
    expect(taskMins({ status: 'IN_PROGRESS', sessions }, now)).toBe(90)
    expect(taskMins({ status: 'PAUSED', sessions }, now)).toBe(60)
  })

  it('la duración editada manda en una completada, pero no en una reabierta', () => {
    const sessions = [sess('2026-12-10T12:00:00', '2026-12-10T13:00:00')]
    expect(taskMins({ status: 'COMPLETED', completedAt: at('2026-12-10T13:00:00'), minutesOverride: 15, sessions })).toBe(15)
    expect(taskMins({ status: 'IN_PROGRESS', minutesOverride: 15, sessions: [...sessions, sess('2026-12-10T14:00:00', null)] }, at('2026-12-10T14:30:00').getTime())).toBe(90)
  })

  it('el tiempo real usa la misma fórmula', () => {
    const t = { status: 'COMPLETED', completedAt: at('2026-12-11T03:00:00'), sessions: [sess('2026-12-10T13:00:00', '2026-12-11T03:00:00')] }
    expect(taskWorkedMinutes(t)).toBe(taskMins(t))
  })
})

describe('meses cerrados: lo completado antes del 1/12/2026 no cambia', () => {
  it('sigue con la fórmula vieja (inicio → fin − pausas, tope 8 h por tarea)', () => {
    const t = {
      status: 'COMPLETED', startedAt: at('2026-11-10T12:00:00'), completedAt: at('2026-11-12T18:00:00'), pausedMinutes: 2 * 24 * 60 - 12 * 60,
      sessions: [sess('2026-11-10T12:00:00', '2026-11-10T18:00:00'), sess('2026-11-11T12:00:00', '2026-11-11T18:00:00'), sess('2026-11-12T12:00:00', '2026-11-12T18:00:00')],
    }
    expect(taskMins(t)).toBe(480)
  })

  it('el corte es el 1/12 a las 00:00 de Argentina', () => {
    const sessions = [sess('2026-11-30T20:00:00', '2026-12-01T02:59:00')] // 6 h 59 min
    const base = { status: 'COMPLETED', startedAt: at('2026-11-30T20:00:00'), pausedMinutes: 0, sessions }
    expect(taskMins({ ...base, completedAt: at('2026-12-01T02:59:00') })).toBe(419) // 30/11 23:59 ART: vieja (sin tope alcanzado da lo mismo)
    expect(taskMins({ ...base, completedAt: at('2026-12-01T03:00:00'), startedAt: at('2026-11-30T12:00:00') })).toBe(419) // 1/12: sesiones
    expect(taskMins({ ...base, completedAt: at('2026-12-01T02:59:00'), startedAt: at('2026-11-30T12:00:00') })).toBe(480) // vieja: inicio → fin con tope
  })

  it('una tarea sin sesiones (datos viejos) usa la fórmula vieja', () => {
    expect(taskMins({ status: 'COMPLETED', startedAt: at('2026-12-10T12:00:00'), completedAt: at('2026-12-10T14:00:00'), pausedMinutes: 30, sessions: [] })).toBe(90)
  })
})

describe('sessionMinutes', () => {
  it('una sesión abierta de una tarea que no está en curso no cuenta', () => {
    expect(sessionMinutes(sess('2026-12-10T12:00:00', null))).toBe(0)
  })
})
