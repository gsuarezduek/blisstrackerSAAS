import { describe, it, expect } from 'vitest'
import { orderTodayTasks, groupBacklogByProject, dueUrgency, normalizeTodaySort, groupFutureTasks, recurrenceRuleLabel } from '../../pages/DashboardParts'

// Fábrica mínima: lo único que miran estas funciones es status, createdAt, project, la
// fecha límite (dueDate) y la fecha de publicación de la pieza vinculada.
let seq = 0
function task({ status = 'PENDING', created = '2026-12-01T12:00:00Z', publish = null, due = null, project = 1 } = {}) {
  seq++
  return {
    id: seq,
    status,
    createdAt: created,
    project: { id: project, name: `P${project}` },
    dueDate: due,
    contentPiece: publish ? { id: seq, scheduledDate: publish } : null,
  }
}
const ids = list => list.map(t => t.id)

describe('orderTodayTasks', () => {
  it('por publicación: la pieza más próxima primero aunque se haya creado antes', () => {
    // Caso real: las piezas se crean en orden de publicación, así que la más lejana es la más nueva.
    const p2 = task({ publish: '2026-12-04', created: '2026-12-01T10:00:00Z' })
    const p3 = task({ publish: '2026-12-07', created: '2026-12-01T11:00:00Z' })
    const p6 = task({ publish: '2026-12-14', created: '2026-12-01T12:00:00Z' })
    expect(ids(orderTodayTasks([p6, p3, p2], 'due'))).toEqual([p2.id, p3.id, p6.id])
  })

  it('por fecha límite: mezcla dueDate y publicación en un solo orden, lo vencido arriba', () => {
    const vencida = task({ due: '2026-12-01' })
    const pieza = task({ publish: '2026-12-05' })
    const vence = task({ due: '2026-12-08' })
    const sinFecha = task({ created: '2026-12-10T12:00:00Z' })
    expect(ids(orderTodayTasks([sinFecha, vence, pieza, vencida], 'due'))).toEqual([vencida.id, pieza.id, vence.id, sinFecha.id])
  })

  it('una pieza con dueDate propio usa la más próxima de las dos fechas', () => {
    const a = task({ publish: '2026-12-20', due: '2026-12-03' })
    const b = task({ due: '2026-12-10' })
    expect(ids(orderTodayTasks([b, a], 'due'))).toEqual([a.id, b.id])
  })

  it("la preferencia vieja 'publish' se sigue entendiendo", () => {
    const p2 = task({ publish: '2026-12-04' })
    const p6 = task({ publish: '2026-12-14' })
    expect(ids(orderTodayTasks([p6, p2], 'publish'))).toEqual([p2.id, p6.id])
    expect(normalizeTodaySort('publish')).toBe('due')
    expect(normalizeTodaySort('asc')).toBe('asc')
    expect(normalizeTodaySort(null)).toBe('due')
  })

  it('por publicación: las tareas sin pieza van después, más nuevas primero', () => {
    const vieja = task({ created: '2026-11-01T12:00:00Z' })
    const nueva = task({ created: '2026-11-20T12:00:00Z' })
    const pieza = task({ publish: '2026-12-20', created: '2026-10-01T12:00:00Z' })
    expect(ids(orderTodayTasks([vieja, pieza, nueva], 'due'))).toEqual([pieza.id, nueva.id, vieja.id])
  })

  it('las pausadas van primero en cualquier orden', () => {
    const pausada = task({ status: 'PAUSED', created: '2026-01-01T12:00:00Z' })
    const pieza = task({ publish: '2026-12-02' })
    const nueva = task({ created: '2026-12-10T12:00:00Z' })
    for (const sort of ['due', 'desc', 'asc']) {
      expect(orderTodayTasks([nueva, pieza, pausada], sort)[0].id).toBe(pausada.id)
    }
  })

  it('más nuevas / más antiguas ignoran la fecha de publicación', () => {
    const a = task({ created: '2026-11-01T12:00:00Z', publish: '2026-12-30' })
    const b = task({ created: '2026-11-10T12:00:00Z', publish: '2026-12-02' })
    const c = task({ created: '2026-11-20T12:00:00Z' })
    expect(ids(orderTodayTasks([b, c, a], 'desc'))).toEqual([c.id, b.id, a.id])
    expect(ids(orderTodayTasks([b, c, a], 'asc'))).toEqual([a.id, b.id, c.id])
  })

  it('no muta la lista recibida', () => {
    const list = [task({ publish: '2026-12-10' }), task({ publish: '2026-12-01' })]
    const before = ids(list)
    orderTodayTasks(list, 'due')
    expect(ids(list)).toEqual(before)
  })
})

describe('groupBacklogByProject', () => {
  it('el proyecto con la publicación más próxima queda primero', () => {
    const sinPieza = task({ project: 1, created: '2026-12-01T12:00:00Z' })
    const lejana = task({ project: 2, publish: '2026-12-20' })
    const proxima = task({ project: 3, publish: '2026-12-05' })
    const groups = groupBacklogByProject([sinPieza, lejana, proxima], 'desc')
    expect(groups.map(g => g.project.id)).toEqual([3, 2, 1])
  })

  it('dentro del proyecto: piezas por publicación y el resto según el toggle', () => {
    const vieja = task({ project: 1, created: '2026-11-01T12:00:00Z' })
    const nueva = task({ project: 1, created: '2026-11-20T12:00:00Z' })
    const pieza = task({ project: 1, publish: '2026-12-05' })
    expect(ids(groupBacklogByProject([vieja, nueva, pieza], 'desc')[0].tasks)).toEqual([pieza.id, nueva.id, vieja.id])
    expect(ids(groupBacklogByProject([vieja, nueva, pieza], 'asc')[0].tasks)).toEqual([pieza.id, vieja.id, nueva.id])
  })

  it('una tarea con fecha límite sube su proyecto como lo hace una pieza', () => {
    const pieza = task({ project: 1, publish: '2026-12-20' })
    const conFecha = task({ project: 2, due: '2026-12-06' })
    expect(groupBacklogByProject([pieza, conFecha], 'desc').map(g => g.project.id)).toEqual([2, 1])
  })
})

describe('dueUrgency', () => {
  const now = new Date('2026-12-04T15:00:00Z') // mediodía del 4 dic en Buenos Aires

  it('sin contenido próximo → sin nivel', () => {
    const r = dueUrgency([task(), task({ publish: '2026-12-10' })], now)
    expect(r).toMatchObject({ urgent: 0, soon: 0, level: null })
    expect(r.tasks).toEqual([])
  })

  it('mañana o en 2 días → naranja', () => {
    const r = dueUrgency([task({ publish: '2026-12-05' }), task({ publish: '2026-12-06' }), task({ publish: '2026-12-07' })], now)
    expect(r).toMatchObject({ urgent: 0, soon: 2, level: 'orange' })
    expect(r.tasks).toHaveLength(2)
  })

  it('hoy o vencida → rojo, aunque también haya naranjas', () => {
    const hoy = task({ publish: '2026-12-04' })
    const vencida = task({ publish: '2026-12-01' })
    const manana = task({ publish: '2026-12-05' })
    const r = dueUrgency([hoy, vencida, manana], now)
    expect(r).toMatchObject({ urgent: 2, soon: 1, level: 'red' })
    expect(ids(r.tasks)).toEqual([hoy.id, vencida.id, manana.id])
  })

  it('cuenta las fechas límite igual que las publicaciones, y separa cuántas son piezas', () => {
    const vencida = task({ due: '2026-12-02' })
    const pieza = task({ publish: '2026-12-04' })
    const lejos = task({ due: '2026-12-20' })
    const r = dueUrgency([vencida, pieza, lejos], now)
    expect(r).toMatchObject({ urgent: 2, soon: 0, content: 1, level: 'red' })
    expect(ids(r.tasks)).toEqual([vencida.id, pieza.id])
  })
})

describe('groupFutureTasks (Programadas)', () => {
  const ft = (id, scheduledFor, extra = {}) => ({ id, scheduledFor, project: { id: 1, name: 'P1' }, ...extra })
  const weeklyMon = { frequency: 'weekly', weekdays: '[1]', endDate: null }
  const meeting = (recurrenceId, recurrence = weeklyMon) => ({ calendarEventParticipant: { event: { recurrenceId, recurrence } } })

  it('una reunión recurrente del Calendario aparece una vez, con su próxima fecha', () => {
    const tasks = [ft(3, '2026-12-28', meeting(7)), ft(1, '2026-12-14', meeting(7)), ft(2, '2026-12-21', meeting(7))]
    const { series, single } = groupFutureTasks(tasks)
    expect(series).toHaveLength(1)
    expect(series[0].next.id).toBe(1)
    expect(ids(series[0].tasks)).toEqual([1, 2, 3])
    expect(series[0].label).toBe('Todos los lunes')
    expect(single).toEqual([])
  })

  it('separa tareas recurrentes, reuniones recurrentes y sueltas', () => {
    const tasks = [
      ft(1, '2026-12-10'),
      ft(2, '2026-12-14', meeting(7)),
      ft(3, '2026-12-15', { recurrenceId: 9, recurrence: { frequency: 'daily' } }),
      ft(4, '2026-12-20', { calendarEventParticipant: { event: { recurrenceId: null, recurrence: null } } }),
    ]
    const { series, single } = groupFutureTasks(tasks)
    expect(series.map(s => s.key)).toEqual(['event:7', 'task:9'])
    expect(series[1].label).toBe('Todos los días')
    expect(ids(single)).toEqual([1, 4])
  })

  it('sin la regla (tarea recién creada) cae en un rótulo genérico', () => {
    const { series } = groupFutureTasks([ft(1, '2026-12-14', { recurrenceId: 5 })])
    expect(series[0].label).toBe('Recurrente')
  })
})

describe('recurrenceRuleLabel', () => {
  it.each([
    [{ frequency: 'weekly', weekdays: '[1,2,3,4,5]' }, 'De lunes a viernes'],
    [{ frequency: 'weekly', weekdays: '[5,1,3]' }, 'Los lunes, miércoles y viernes'],
    [{ frequency: 'weekly', weekdays: '[]' }, 'Todas las semanas'],
    [{ frequency: 'monthly', dayOfMonth: 14 }, 'Todos los meses, el día 14'],
    [{ frequency: 'annual', dayOfMonth: 3, month: 12 }, 'Todos los años, el 3 de dic'],
    [{ frequency: 'weekly', weekdays: '[1]', endDate: '2027-03-31' }, 'Todos los lunes · hasta el 31 de mar'],
  ])('%j → %s', (rule, label) => {
    expect(recurrenceRuleLabel(rule)).toBe(label)
  })
})
