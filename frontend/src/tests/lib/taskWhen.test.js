// Sección "Cuándo" de crear tarea: lógica pura de lib/taskWhen.js — qué modo resulta,
// qué se valida y qué campos le llegan a POST /tasks (los mismos que mandaba el
// formulario anterior, el backend no cambió).
import { describe, it, expect } from 'vitest'
import { initialWhen, whenMode, validateWhen, whenBody, whenSummary, fmtDay, fmtTimeRange } from '../../lib/taskWhen'

const TODAY = '2026-12-20' // domingo
const w = patch => ({ ...initialWhen(TODAY), ...patch })

describe('initialWhen', () => {
  it('arranca para hoy, sin horario ni fecha límite', () => {
    const s = initialWhen(TODAY)
    expect(whenMode(s, TODAY)).toBe('normal')
    expect(whenBody(s, TODAY)).toEqual({})
    expect(whenSummary(s, TODAY)).toBeNull()
  })

  it('precarga la fecha límite solo si no pasó', () => {
    expect(initialWhen(TODAY, '2026-12-28').dueDate).toBe('2026-12-28')
    expect(initialWhen(TODAY, '2026-12-01').dueDate).toBe('')
  })
})

describe('whenMode', () => {
  it('otro día = tarea futura; hoy (o vacío) = normal; "se repite" gana', () => {
    expect(whenMode(w({ doOn: '2026-12-23' }), TODAY)).toBe('future')
    expect(whenMode(w({ doOn: TODAY }), TODAY)).toBe('normal')
    expect(whenMode(w({ doOn: '' }), TODAY)).toBe('normal')
    expect(whenMode(w({ doOn: '2026-12-23', recurring: true }), TODAY)).toBe('recurring')
  })
})

describe('whenBody', () => {
  it('tarea futura con horario y fecha límite', () => {
    expect(whenBody(w({ doOn: '2026-12-23', time: '10:00', durationMins: 60, dueDate: '2026-12-28' }), TODAY)).toEqual({
      scheduledFor: '2026-12-23', scheduledTime: '10:00', scheduledDurationMins: 60, dueDate: '2026-12-28',
    })
  })

  it('el horario de una tarea para hoy no manda scheduledFor (cae en la jornada de hoy)', () => {
    expect(whenBody(w({ time: '09:00' }), TODAY)).toEqual({ scheduledTime: '09:00', scheduledDurationMins: 30 })
  })

  it('recurrente semanal: manda la regla, el horario, y NO la fecha límite', () => {
    const body = whenBody(w({ recurring: true, weekdays: [1, 3], time: '09:00', dueDate: '2026-12-28' }), TODAY)
    expect(body).toEqual({ recurrence: { frequency: 'weekly', weekdays: [1, 3] }, scheduledTime: '09:00', scheduledDurationMins: 30 })
  })

  it('recurrente mensual / anual toman día (y mes) de recurDate; fin personalizado', () => {
    expect(whenBody(w({ recurring: true, frequency: 'monthly', recurDate: '2026-12-14' }), TODAY).recurrence)
      .toEqual({ frequency: 'monthly', dayOfMonth: 14 })
    expect(whenBody(w({ recurring: true, frequency: 'annual', recurDate: '2027-03-05', endMode: 'custom', endDate: '2030-01-01' }), TODAY).recurrence)
      .toEqual({ frequency: 'annual', dayOfMonth: 5, month: 3, endDate: '2030-01-01' })
  })
})

describe('validateWhen', () => {
  it('acepta lo normal', () => {
    expect(validateWhen(w({}), TODAY)).toBe('')
    expect(validateWhen(w({ doOn: '2026-12-23', dueDate: '2026-12-23' }), TODAY)).toBe('')
  })

  it('rechaza fechas pasadas y una fecha límite antes del día en que se hace', () => {
    expect(validateWhen(w({ doOn: '2026-12-19' }), TODAY)).toMatch(/anterior a hoy/)
    expect(validateWhen(w({ dueDate: '2026-12-19' }), TODAY)).toMatch(/fecha límite/)
    expect(validateWhen(w({ doOn: '2026-12-23', dueDate: '2026-12-22' }), TODAY)).toMatch(/anterior al día en que la hacés/)
  })

  it('recurrente: pide días de la semana y fecha de fin; ignora la fecha límite', () => {
    expect(validateWhen(w({ recurring: true }), TODAY)).toMatch(/día de la semana/)
    expect(validateWhen(w({ recurring: true, weekdays: [1], endMode: 'custom' }), TODAY)).toMatch(/finalización/)
    expect(validateWhen(w({ recurring: true, weekdays: [1], endMode: 'custom', endDate: '2026-12-01' }), TODAY)).toMatch(/anterior a hoy/)
    expect(validateWhen(w({ recurring: true, weekdays: [1], dueDate: '2026-12-01' }), TODAY)).toBe('')
  })
})

describe('rótulos', () => {
  it('fmtDay: hoy, mañana, día corto y el año si no es el actual', () => {
    expect(fmtDay(TODAY, TODAY)).toBe('hoy')
    expect(fmtDay('2026-12-21', TODAY)).toBe('mañana')
    expect(fmtDay('2026-12-23', TODAY)).toBe('mié 23 dic')
    expect(fmtDay('2027-01-04', TODAY)).toBe('lun 4 ene 2027')
  })

  it('fmtTimeRange suma la duración (y da la vuelta a la medianoche)', () => {
    expect(fmtTimeRange('10:00', 60)).toBe('10:00 – 11:00')
    expect(fmtTimeRange('09:45', 30)).toBe('09:45 – 10:15')
    expect(fmtTimeRange('23:30', 60)).toBe('23:30 – 00:30')
  })

  it('whenSummary resume lo que se eligió', () => {
    expect(whenSummary(w({ doOn: '2026-12-23', time: '10:00', durationMins: 60, dueDate: '2026-12-28' }), TODAY))
      .toBe('Aparece el mié 23 dic · ocupa 10:00 – 11:00 en el Calendario · vence el lun 28 dic')
    expect(whenSummary(w({ dueDate: '2026-12-21' }), TODAY)).toBe('Para hoy · vence mañana')
    expect(whenSummary(w({ recurring: true, weekdays: [1], time: '09:00' }), TODAY, 'Todos los lunes'))
      .toBe('Todos los lunes · ocupa 09:00 – 09:30 en el Calendario cada vez')
  })
})
