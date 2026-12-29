jest.mock('../../src/lib/prisma', () => ({}))

const { _test: { hasNewDebtSince } } = require('../../src/controllers/finanzas/tasks.controller')

// Cuándo reabre "Cobrar…" una tarea que alguien ya dio por hecha. El recorrido
// completo está en tests/db/financeTasks.test.js; acá, los bordes de fecha.
const at = (s) => new Date(s)
const done = (doneAt, doneById = 1) => ({ doneAt: doneAt && at(doneAt), doneById })
const inv = (dueDate, createdAt = '2026-01-01T12:00:00Z') => ({ dueDate: at(dueDate), createdAt: at(createdAt) })

describe('hasNewDebtSince', () => {
  it('si se cerró sola, cualquier deuda es nueva', () => {
    expect(hasNewDebtSince(done('2026-12-10T15:00:00Z', null), [inv('2026-11-01T12:00:00Z')])).toBe(true)
  })

  it('la que ya estaba vencida al darla por hecha no cuenta', () => {
    expect(hasNewDebtSince(done('2026-12-10T15:00:00Z'), [inv('2026-12-09T12:00:00Z')])).toBe(false)
  })

  it('la que vencía ese mismo día todavía no estaba vencida: es nueva, a cualquier hora del cierre', () => {
    for (const hour of ['00:30', '11:59', '12:01', '23:30']) {
      expect(hasNewDebtSince(done(`2026-12-10T${hour}:00Z`), [inv('2026-12-10T12:00:00Z')])).toBe(true)
    }
  })

  it('una cargada después cuenta aunque su vencimiento sea viejo', () => {
    expect(hasNewDebtSince(done('2026-12-10T15:00:00Z'), [inv('2026-10-01T12:00:00Z', '2026-12-10T15:01:00Z')])).toBe(true)
  })

  it('alcanza con una nueva entre varias viejas', () => {
    expect(hasNewDebtSince(done('2026-12-10T15:00:00Z'), [inv('2026-11-01T12:00:00Z'), inv('2026-12-20T12:00:00Z')])).toBe(true)
  })
})
