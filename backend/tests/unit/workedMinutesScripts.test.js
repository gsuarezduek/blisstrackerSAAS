// Scripts de la auditoría 5.2 (cerrar sesiones colgadas) y 5.5 (comparar la
// fórmula vieja de minutos con la nueva). El SQL del arreglo se probó en local
// dentro de una transacción deshecha; acá van las partes puras.
jest.mock('../../src/lib/prisma', () => ({}))

const { summarize } = require('../../scripts/repair-hanging-sessions')
const { compareTasks, newMinutes, oldMinutes, lastClosedMonth } = require('../../scripts/compare-worked-minutes')

const at = h => new Date(Date.UTC(2026, 11, 10, 12) + h * 3600 * 1000)

describe('repair-hanging-sessions: summarize', () => {
  it('cuenta sesiones y minutos por estado; solo lo medido con sesiones cambia métricas', () => {
    const rows = [
      { status: 'COMPLETED', startedAt: at(0), newEnd: at(3), completedAt: at(3) },
      { status: 'COMPLETED', startedAt: at(-500), newEnd: at(-498), completedAt: new Date('2026-11-20T15:00:00Z') }, // mes cerrado
      { status: 'PAUSED', startedAt: at(0), newEnd: at(12), completedAt: null }, // 12 h → tope 10 h en métricas
      { status: 'PENDING', startedAt: at(0), newEnd: at(0), completedAt: null },
    ]
    expect(summarize(rows)).toEqual({
      COMPLETED: { sesiones: 2, minutos: 300, minutosQueCambianMetricas: 180 },
      PAUSED:    { sesiones: 1, minutos: 720, minutosQueCambianMetricas: 600 },
      PENDING:   { sesiones: 1, minutos: 0,   minutosQueCambianMetricas: 0 },
    })
  })
})

describe('compare-worked-minutes', () => {
  // 6 h por día durante 3 días: la vieja topea la tarea entera en 8 h, la nueva suma 18 h.
  const multiDay = {
    userId: 1, user: { name: 'Ana' }, project: { name: 'Acme' }, isAgentTask: false,
    startedAt: at(0), completedAt: at(54), pausedMinutes: 36 * 60,
    sessions: [
      { startedAt: at(0), endedAt: at(6) }, { startedAt: at(24), endedAt: at(30) }, { startedAt: at(48), endedAt: at(54) },
    ],
  }

  it('la tarea de varios días: vieja 8 h, nueva 18 h', () => {
    expect(oldMinutes(multiDay)).toBe(480)
    expect(newMinutes(multiDay)).toBe(1080)
  })

  it('una sesión olvidada: la nueva la topea en 10 h salvo que esté revisada', () => {
    const t = { ...multiDay, sessions: [{ startedAt: at(0), endedAt: at(14) }] }
    expect(newMinutes(t)).toBe(600)
    expect(newMinutes({ ...t, sessions: [{ ...t.sessions[0], reviewedAt: at(20) }] })).toBe(840)
  })

  it('la duración editada a mano manda en las dos; sin sesiones dan igual', () => {
    expect(oldMinutes({ ...multiDay, minutesOverride: 90 })).toBe(90)
    expect(newMinutes({ ...multiDay, minutesOverride: 90 })).toBe(90)
    const noSessions = { ...multiDay, sessions: [] }
    expect(newMinutes(noSessions)).toBe(oldMinutes(noSessions))
  })

  it('agrupa por persona y proyecto, ordenado por la diferencia más grande', () => {
    const small = { ...multiDay, user: { name: 'Beto' }, project: { name: 'Zeta' }, startedAt: at(0), completedAt: at(1), pausedMinutes: 0, sessions: [{ startedAt: at(0), endedAt: at(1) }] }
    const agent = { ...small, isAgentTask: true, user: { name: 'Ana' } }
    const { byPerson, byProject, totals } = compareTasks([small, multiDay, agent])
    expect(byPerson[0]).toMatchObject({ nombre: 'Ana', tareas: 1, vieja: 480, nueva: 1080, diferencia: 600 })
    expect(byPerson.map(r => r.nombre)).toEqual(['Ana', 'Beto', 'Ana (agente)'])
    expect(byProject[0]).toMatchObject({ nombre: 'Acme', diferencia: 600 })
    expect(totals).toEqual({ tareas: 3, sinSesiones: 0, vieja: 600, nueva: 1200 })
  })

  it('el último mes cerrado, en hora de Buenos Aires', () => {
    expect(lastClosedMonth(new Date('2026-12-20T15:00:00Z'))).toBe('2026-11')
    expect(lastClosedMonth(new Date('2027-01-01T01:00:00Z'))).toBe('2026-11') // todavía 31/12 en BA
    expect(lastClosedMonth(new Date('2027-01-15T15:00:00Z'))).toBe('2026-12')
  })
})
