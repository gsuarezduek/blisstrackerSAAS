/**
 * Cerrar una tarea, siempre igual (lib/taskClose.js). Los caminos que
 * completaban tareas fuera de `completeTask` no sumaban la pausa en curso:
 * 30 minutos de trabajo y 5 días en pausa, cerrada al reasignar, daban 8 h.
 */
const { completionData, closeTask, closeOpenSessions } = require('../../src/lib/taskClose')

const NOW = new Date('2026-12-20T15:00:00Z')
const H = 3600 * 1000

function db() {
  return { task: { update: jest.fn() }, taskSession: { updateMany: jest.fn() } }
}

describe('completionData', () => {
  it('pausada: lo que estuvo parada suma a las pausas (30 min trabajados + 5 días en pausa siguen siendo 30 min)', () => {
    const startedAt = new Date(NOW.getTime() - 5 * 24 * H - 30 * 60000)
    const pausedAt = new Date(NOW.getTime() - 5 * 24 * H)
    const data = completionData({ status: 'PAUSED', startedAt, pausedAt }, NOW)
    expect(data).toMatchObject({ status: 'COMPLETED', completedAt: NOW, pausedAt: null, blockedReason: null, pausedMinutes: { increment: 5 * 24 * 60 } })
    const worked = Math.round((NOW - startedAt) / 60000) - data.pausedMinutes.increment
    expect(worked).toBe(30)
  })

  it('bloqueada: igual que pausada', () => {
    const data = completionData({ status: 'BLOCKED', startedAt: new Date(NOW - 2 * H), pausedAt: new Date(NOW - H) }, NOW)
    expect(data.pausedMinutes).toEqual({ increment: 60 })
  })

  it('pendiente: arranca ahora y dura 0', () => {
    const data = completionData({ status: 'PENDING', startedAt: null, pausedAt: null }, NOW)
    expect(data.startedAt).toBe(NOW)
    expect(data).not.toHaveProperty('pausedMinutes')
  })

  it('en curso: no toca las pausas ni el inicio', () => {
    const data = completionData({ status: 'IN_PROGRESS', startedAt: new Date(NOW - H), pausedAt: null }, NOW)
    expect(data).not.toHaveProperty('pausedMinutes')
    expect(data).not.toHaveProperty('startedAt')
  })
})

describe('closeTask', () => {
  it('completa la tarea y cierra su sesión abierta en el mismo instante', async () => {
    const d = db()
    const done = await closeTask(d, { id: 7, status: 'PAUSED', startedAt: new Date(NOW - 2 * H), pausedAt: new Date(NOW - H) }, { now: NOW, extraData: { isBacklog: false } })
    expect(done).toBe(true)
    expect(d.task.update).toHaveBeenCalledWith({ where: { id: 7 }, data: expect.objectContaining({ status: 'COMPLETED', pausedMinutes: { increment: 60 }, isBacklog: false }) })
    expect(d.taskSession.updateMany).toHaveBeenCalledWith({ where: { taskId: 7, endedAt: null }, data: { endedAt: NOW } })
  })

  it('una ya completada no se toca', async () => {
    const d = db()
    expect(await closeTask(d, { id: 7, status: 'COMPLETED' })).toBe(false)
    expect(d.task.update).not.toHaveBeenCalled()
  })

  it('closeOpenSessions cierra las sesiones de varias tareas y no hace nada sin tareas', async () => {
    const d = db()
    await closeOpenSessions(d, [], NOW)
    expect(d.taskSession.updateMany).not.toHaveBeenCalled()
    await closeOpenSessions(d, [1, 2], NOW)
    expect(d.taskSession.updateMany).toHaveBeenCalledWith({ where: { taskId: { in: [1, 2] }, endedAt: null }, data: { endedAt: NOW } })
  })
})
