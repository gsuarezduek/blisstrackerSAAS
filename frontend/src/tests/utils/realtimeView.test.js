import { describe, it, expect } from 'vitest'
import { plural, agentRowName, splitAgents, workingAgentsByOwner, sharedOwner, fmtClock } from '../../utils/realtimeView'

const gaston = { id: 1, name: 'Gaston Suarez' }
const cande  = { id: 2, name: 'Cande' }
const row = (key, owner, working, agent = { id: key, label: `A${key}` }) => ({
  key: `a:${key}`, agent, owner, currentTasks: working ? [{ id: key * 10 }] : [], stats: { completedToday: 0, minutesToday: 0 },
})

describe('plural', () => {
  it('singular con 1', () => expect(plural(1, 'activo', 'activos')).toBe('1 activo'))
  it('plural con 0 y con 2', () => {
    expect(plural(0, 'activo', 'activos')).toBe('0 activos')
    expect(plural(2, 'activo', 'activos')).toBe('2 activos')
  })
})

describe('agentRowName', () => {
  it('usa el nombre del agente', () => expect(agentRowName(row(3, gaston, true))).toBe('A3'))
  it('sin nombre cae al id', () => expect(agentRowName(row(3, gaston, true, { id: 3, label: '' }))).toBe('Agente #3'))
  it('sin agente tomado se nombra por el dueño', () =>
    expect(agentRowName(row(3, gaston, true, null))).toBe('Agentes de Gaston'))
})

describe('splitAgents', () => {
  it('separa trabajando de en reposo, conservando el orden', () => {
    const rows = [row(1, gaston, true), row(2, gaston, false), row(3, cande, true), row(4, cande, false)]
    const { working, idle } = splitAgents(rows)
    expect(working.map(r => r.key)).toEqual(['a:1', 'a:3'])
    expect(idle.map(r => r.key)).toEqual(['a:2', 'a:4'])
  })
})

describe('workingAgentsByOwner', () => {
  it('agrupa por dueño solo a los que están trabajando', () => {
    const map = workingAgentsByOwner([row(1, gaston, true), row(2, gaston, false), row(3, gaston, true), row(4, cande, false)])
    expect(map.get(1).map(r => r.key)).toEqual(['a:1', 'a:3'])
    expect(map.has(2)).toBe(false)
  })
})

describe('sharedOwner', () => {
  it('devuelve el dueño si todos son de la misma persona', () =>
    expect(sharedOwner([row(1, gaston, true), row(2, gaston, false)])).toBe(gaston))
  it('null si hay más de un dueño', () =>
    expect(sharedOwner([row(1, gaston, true), row(2, cande, false)])).toBeNull())
  it('null sin agentes', () => expect(sharedOwner([])).toBeNull())
})

describe('fmtClock', () => {
  it('formatea hora y minutos en 24 h', () => {
    const d = new Date(2026, 11, 20, 9, 5)
    expect(fmtClock(d.toISOString())).toBe('09:05')
  })
  it('vacío sin fecha', () => expect(fmtClock(null)).toBe(''))
})
