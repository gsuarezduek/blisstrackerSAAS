import { describe, it, expect } from 'vitest'
import { openCount, openBreakdown, activityInfo, sortProjects, STALE_DAYS } from '../../utils/projectsView'

const NOW = new Date(2026, 11, 20, 15, 0).getTime()
const daysBefore = (n, hour = 12) => new Date(2026, 11, 20 - n, hour, 0).toISOString()

describe('openCount / openBreakdown', () => {
  const counts = { PENDING: 5, IN_PROGRESS: 1, PAUSED: 2, BLOCKED: 1, COMPLETED_WEEK: 9 }
  it('abiertas = pendientes + en curso + pausadas + bloqueadas (no las completadas)', () =>
    expect(openCount(counts)).toBe(9))
  it('sin conteos → 0', () => expect(openCount(null)).toBe(0))
  it('el desglose lista solo lo que tiene algo, con plural', () => {
    expect(openBreakdown(counts)).toBe('1 en curso · 5 pendientes · 2 pausadas · 1 bloqueada')
    expect(openBreakdown({ PENDING: 1 })).toBe('1 pendiente')
    expect(openBreakdown({})).toBe('')
  })
})

describe('activityInfo', () => {
  it('sin tareas', () => expect(activityInfo(null, NOW)).toMatchObject({ none: true, stale: false }))
  it('hoy y ayer por día calendario, no por 24 h', () => {
    expect(activityInfo(daysBefore(0, 1), NOW).label).toBe('hoy')
    expect(activityInfo(daysBefore(1, 23), NOW).label).toBe('ayer')
  })
  it('días, semanas y meses', () => {
    expect(activityInfo(daysBefore(5), NOW).label).toBe('hace 5 días')
    expect(activityInfo(daysBefore(21), NOW).label).toBe('hace 3 semanas')
    expect(activityInfo(daysBefore(95), NOW).label).toBe('hace 3 meses')
  })
  it(`"sin movimiento" recién pasados ${STALE_DAYS} días`, () => {
    expect(activityInfo(daysBefore(STALE_DAYS), NOW).stale).toBe(false)
    expect(activityInfo(daysBefore(STALE_DAYS + 1), NOW).stale).toBe(true)
  })
})

describe('sortProjects', () => {
  const p = (id, name, extra = {}) => ({ id, name, taskCounts: {}, ...extra })
  const list = [
    p(1, 'Beta',  { lastActivityAt: daysBefore(2), taskCounts: { BLOCKED: 1 } }),
    p(2, 'Alfa',  { lastActivityAt: daysBefore(30) }),
    p(3, 'Gamma', { lastActivityAt: null, starred: true }),
    p(4, 'Delta', { lastActivityAt: daysBefore(0), taskCounts: { IN_PROGRESS: 2, COMPLETED_WEEK: 3 } }),
  ]
  const names = sort => sortProjects(list, sort).map(x => x.name)

  it('nombre', () => expect(names('name')).toEqual(['Alfa', 'Beta', 'Delta', 'Gamma']))
  it('actividad reciente: lo último primero, sin actividad al final', () =>
    expect(names('recent')).toEqual(['Delta', 'Beta', 'Alfa', 'Gamma']))
  it('sin movimiento primero: los que nunca tuvieron tareas antes que nadie', () =>
    expect(names('stale')).toEqual(['Gamma', 'Alfa', 'Beta', 'Delta']))
  it('bloqueadas y destacados primero', () => {
    expect(names('blocked')[0]).toBe('Beta')
    expect(names('starred')[0]).toBe('Gamma')
  })
  it('más activos', () => expect(names('active')[0]).toBe('Delta'))
  it('no muta la lista original', () => {
    sortProjects(list, 'recent')
    expect(list.map(x => x.id)).toEqual([1, 2, 3, 4])
  })
})
