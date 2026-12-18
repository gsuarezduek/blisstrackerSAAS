// Criterio único de la fecha límite (lib/taskDueDate.js) y armado del resumen diario
// (services/taskDueDigest.service.js#buildDueDigest).

jest.mock('../../src/services/pushNotification.service', () => ({ sendPushToUser: jest.fn(() => Promise.resolve()) }))

const {
  isYMD, parseDueDateInput, fmtDueShort, dueChangeMessage, dueChangeRecipients, notifyDueChange,
} = require('../../src/lib/taskDueDate')
const { buildDueDigest, digestMessage } = require('../../src/services/taskDueDigest.service')

const TODAY = '2026-12-18'

describe('isYMD', () => {
  it('acepta fechas reales y rechaza las que no existen o mal formadas', () => {
    expect(isYMD('2026-12-18')).toBe(true)
    expect(isYMD('2028-02-29')).toBe(true)
    expect(isYMD('2026-02-30')).toBe(false)
    expect(isYMD('2026-13-01')).toBe(false)
    expect(isYMD('18/12/2026')).toBe(false)
    expect(isYMD(null)).toBe(false)
  })
})

describe('parseDueDateInput', () => {
  it('undefined no toca nada; null o vacío la quitan', () => {
    expect(parseDueDateInput(undefined, { today: TODAY })).toEqual({ skip: true })
    expect(parseDueDateInput(null, { today: TODAY })).toEqual({ value: null })
    expect(parseDueDateInput('', { today: TODAY })).toEqual({ value: null })
  })

  it('acepta hoy y fechas futuras', () => {
    expect(parseDueDateInput(TODAY, { today: TODAY })).toEqual({ value: TODAY })
    expect(parseDueDateInput('2026-12-24', { today: TODAY })).toEqual({ value: '2026-12-24' })
  })

  it('rechaza formato inválido y fechas pasadas', () => {
    expect(parseDueDateInput('2026-02-30', { today: TODAY }).error).toMatch(/inválida/)
    expect(parseDueDateInput('2026-12-17', { today: TODAY }).error).toMatch(/anterior a hoy/)
  })

  it('una tarea ya vencida puede conservar su fecha (el modal la reenvía al editar otra cosa)', () => {
    expect(parseDueDateInput('2026-12-10', { today: TODAY, current: '2026-12-10' })).toEqual({ value: '2026-12-10' })
    // pero no moverla a OTRA fecha pasada
    expect(parseDueDateInput('2026-12-09', { today: TODAY, current: '2026-12-10' }).error).toBeTruthy()
  })

  it('no puede vencer antes de que la tarea aparezca', () => {
    const opts = { today: TODAY, scheduledFor: '2026-12-22' }
    expect(parseDueDateInput('2026-12-20', opts).error).toMatch(/aparece/)
    expect(parseDueDateInput('2026-12-22', opts)).toEqual({ value: '2026-12-22' })
  })
})

describe('fmtDueShort / dueChangeMessage', () => {
  it('formatea sin pasar por timezone, con año solo si cambia', () => {
    expect(fmtDueShort('2026-12-01', TODAY)).toBe('1 dic')
    expect(fmtDueShort('2027-01-05', TODAY)).toBe('5 ene 2027')
  })

  it('describe poner, cambiar y quitar', () => {
    expect(dueChangeMessage('Enviar propuesta', null, '2026-12-20', TODAY)).toBe('le puso fecha límite a "Enviar propuesta": vence el 20 dic')
    expect(dueChangeMessage('Enviar propuesta', '2026-12-20', '2026-12-23', TODAY)).toBe('cambió la fecha límite de "Enviar propuesta": ahora vence el 23 dic (antes el 20 dic)')
    expect(dueChangeMessage('Enviar propuesta', '2026-12-20', null, TODAY)).toBe('le quitó la fecha límite a "Enviar propuesta"')
  })
})

describe('dueChangeRecipients', () => {
  it('tarea delegada: avisa a la otra parte', () => {
    expect([...dueChangeRecipients({ userId: 2, createdById: 1 }, 2)]).toEqual([1])
    expect([...dueChangeRecipients({ userId: 2, createdById: 1 }, 1)]).toEqual([2])
  })
  it('tarea propia cambiada por su dueño: nadie', () => {
    expect(dueChangeRecipients({ userId: 2, createdById: null }, 2).size).toBe(0)
  })
  it('un admin ajeno: las dos partes', () => {
    expect([...dueChangeRecipients({ userId: 2, createdById: 1 }, 9)].sort()).toEqual([1, 2])
  })
})

describe('notifyDueChange', () => {
  const prisma = { notification: { createMany: jest.fn() } }
  beforeEach(() => prisma.notification.createMany.mockClear())
  const base = { actorId: 2, actorName: 'Ana', workspaceId: 1, today: TODAY }

  it('crea TASK_DUE_CHANGED para quien delegó', async () => {
    await notifyDueChange(prisma, { ...base, task: { id: 5, userId: 2, createdById: 1, projectId: 3, description: 'X', scheduledFor: null }, prev: null, next: '2026-12-20' })
    expect(prisma.notification.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ userId: 1, actorId: 2, taskId: 5, type: 'TASK_DUE_CHANGED' })],
    })
  })

  it('no avisa si el valor no cambió ni si la tarea todavía no aparece', async () => {
    const task = { id: 5, userId: 2, createdById: 1, projectId: 3, description: 'X', scheduledFor: null }
    await notifyDueChange(prisma, { ...base, task, prev: '2026-12-20', next: '2026-12-20' })
    await notifyDueChange(prisma, { ...base, task: { ...task, scheduledFor: '2026-12-25' }, prev: null, next: '2026-12-26' })
    expect(prisma.notification.createMany).not.toHaveBeenCalled()
  })
})

describe('buildDueDigest', () => {
  const t = (id, userId, dueDate, createdById = null) => ({ id, userId, dueDate, createdById, description: `Tarea ${id}`, projectId: 1 })

  it('agrupa por persona: vencen hoy vs vencidas, ignora lo futuro', () => {
    const { digests } = buildDueDigest([
      t(1, 1, TODAY), t(2, 1, '2026-12-15'), t(3, 1, '2026-12-25'),
      t(4, 2, TODAY),
    ], TODAY)
    const ana = digests.find(d => d.userId === 1)
    expect(ana).toMatchObject({ dueToday: 1, overdue: 1, single: null })
    expect(ana.message).toBe('Hoy vence 1 tarea y tenés 1 vencida')
    const beto = digests.find(d => d.userId === 2)
    expect(beto.message).toBe('Hoy vence 1 tarea: "Tarea 4"')
    expect(beto.single.id).toBe(4)
  })

  it('a quien delegó: solo lo que venció AYER, y solo si es de otra persona', () => {
    const { delegated } = buildDueDigest([
      t(1, 2, '2026-12-17', 1),  // delegada, venció ayer → sí
      t(2, 2, '2026-12-16', 1),  // venció antes de ayer → ya se avisó
      t(3, 1, '2026-12-17', 1),  // creada para sí misma → no
      t(4, 2, '2026-12-17'),     // sin createdById → no
    ], TODAY)
    expect(delegated).toEqual([{ creatorId: 1, task: expect.objectContaining({ id: 1 }) }])
  })

  it('textos del resumen', () => {
    expect(digestMessage({ dueToday: 3, overdue: 0 })).toBe('Hoy vencen 3 tareas')
    expect(digestMessage({ dueToday: 0, overdue: 2 })).toBe('Tenés 2 tareas vencidas')
    expect(digestMessage({ dueToday: 2, overdue: 3 })).toBe('Hoy vencen 2 tareas y tenés 3 vencidas')
  })
})
