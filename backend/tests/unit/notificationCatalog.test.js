const fs = require('fs')
const path = require('path')
const { INFO_TYPES, URGENT_TYPES, bucketOf, isUrgent, pendingActionWhere } = require('../../src/lib/notificationCatalog')
const { recipientsOf } = require('../../src/lib/notificationEmitter')

const schema = fs.readFileSync(path.join(__dirname, '../../prisma/schema.prisma'), 'utf8')
const ENUM = schema.match(/enum NotificationType \{([\s\S]*?)\n\}/)[1]
  .split('\n').map(l => l.trim().split(/\s/)[0]).filter(Boolean)

const task = (o = {}) => ({ status: 'BLOCKED', isAgentTask: false, userId: 2, createdById: 3, followers: [], ...o })

describe('notificationCatalog', () => {
  it('solo nombra tipos que existen, y nada es informativo y urgente a la vez', () => {
    for (const t of [...INFO_TYPES, ...URGENT_TYPES]) expect(ENUM).toContain(t)
    expect(INFO_TYPES.filter(t => URGENT_TYPES.includes(t))).toEqual([])
  })

  it('un tipo sin clasificar cae en "Para vos", nunca se esconde', () => {
    expect(bucketOf('TIPO_NUEVO')).toBe('action')
    expect(bucketOf('COMPLETED')).toBe('info')
  })

  it('un bloqueo es urgente solo si sigue bloqueado y le toca a la persona', () => {
    const n = { type: 'BLOCKED' }
    expect(isUrgent(n, task(), 3)).toBe(true) // la delegó
    expect(isUrgent(n, task({ followers: [{ id: 1 }] }), 9)).toBe(true) // la sigue
    expect(isUrgent(n, task({ isAgentTask: true, userId: 9 }), 9)).toBe(true) // de su agente
    expect(isUrgent(n, task(), 9)).toBe(false) // solo es del equipo
    expect(isUrgent(n, task({ status: 'IN_PROGRESS' }), 3)).toBe(false) // ya se destrabó
    expect(isUrgent(n, null, 3)).toBe(false)
  })

  it('el resumen de vencimientos deja de contar al día', () => {
    const now = new Date('2026-12-26T12:00:00Z')
    expect(pendingActionWhere(now).NOT).toEqual({
      type: 'TASK_DUE', actorId: null, createdAt: { lt: new Date('2026-12-25T12:00:00Z') },
    })
  })

  it('emite una vez por persona aunque el lote traiga varias', () => {
    const a = { userId: 1, workspaceId: 1 }
    expect(recipientsOf([a, a, { userId: 2, workspaceId: 1 }])).toEqual([a, { userId: 2, workspaceId: 1 }])
    expect(recipientsOf(a)).toEqual([a])
  })
})
