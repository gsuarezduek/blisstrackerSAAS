// Fecha límite (Task.dueDate) en el frontend: texto y semáforo, la fecha límite
// efectiva (dueDate o publicación de Contenido) y los atajos del selector.
import { describe, it, expect } from 'vitest'
import { fmtDueDate, dueToneClass, effectiveDueDate, dueDateShortcuts } from '../../utils/format'

// Mediodía del jueves 17 dic 2026 en Buenos Aires.
const now = new Date('2026-12-17T15:00:00Z')

describe('fmtDueDate', () => {
  it('próximos días', () => {
    expect(fmtDueDate('2026-12-17', now)).toMatchObject({ days: 0, text: 'vence hoy', urgent: true, soon: false })
    expect(fmtDueDate('2026-12-18', now)).toMatchObject({ days: 1, text: 'vence mañana', urgent: false, soon: true })
    expect(fmtDueDate('2026-12-19', now)).toMatchObject({ days: 2, text: 'vence en 2 días', soon: true })
    expect(fmtDueDate('2026-12-21', now).text).toBe('vence el lunes')
    expect(fmtDueDate('2026-12-30', now)).toMatchObject({ urgent: false, soon: false })
    expect(fmtDueDate('2026-12-30', now).text).toMatch(/^vence el 30/)
  })

  it('vencidas', () => {
    expect(fmtDueDate('2026-12-16', now)).toMatchObject({ days: -1, text: 'venció ayer', urgent: true })
    expect(fmtDueDate('2026-12-14', now).text).toBe('venció hace 3 días')
    expect(fmtDueDate('2026-12-01', now).text).toMatch(/^venció el 1/)
  })

  it('otro año lleva el año', () => {
    expect(fmtDueDate('2027-01-20', now).text).toMatch(/2027/)
  })

  it('sin fecha → null', () => {
    expect(fmtDueDate(null, now)).toBeNull()
  })

  it('semáforo', () => {
    expect(dueToneClass(fmtDueDate('2026-12-16', now))).toMatch(/red/)
    expect(dueToneClass(fmtDueDate('2026-12-18', now))).toMatch(/orange/)
    expect(dueToneClass(fmtDueDate('2026-12-30', now))).toMatch(/gray/)
  })
})

describe('effectiveDueDate', () => {
  it('dueDate, publicación de la pieza, o la más próxima de las dos', () => {
    expect(effectiveDueDate({ dueDate: '2026-12-20' })).toBe('2026-12-20')
    expect(effectiveDueDate({ contentPiece: { scheduledDate: '2026-12-22' } })).toBe('2026-12-22')
    expect(effectiveDueDate({ dueDate: '2026-12-25', contentPiece: { scheduledDate: '2026-12-22' } })).toBe('2026-12-22')
    expect(effectiveDueDate({})).toBeNull()
  })
})

describe('dueDateShortcuts', () => {
  const values = n => Object.fromEntries(dueDateShortcuts(n).map(s => [s.key, s.value]))

  it('un jueves: viernes de esta semana y el lunes que viene', () => {
    expect(values(now)).toEqual({ today: '2026-12-17', tomorrow: '2026-12-18', friday: '2026-12-18', monday: '2026-12-21' })
  })

  it('un viernes: el viernes es el de la semana próxima', () => {
    expect(values(new Date('2026-12-18T15:00:00Z')).friday).toBe('2026-12-25')
  })

  it('un domingo: viernes y lunes de la semana que empieza', () => {
    expect(values(new Date('2026-12-20T15:00:00Z'))).toMatchObject({ friday: '2026-12-25', monday: '2026-12-21' })
  })
})
