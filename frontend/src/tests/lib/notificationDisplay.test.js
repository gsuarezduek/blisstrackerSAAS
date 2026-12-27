import { describe, it, expect } from 'vitest'
import {
  actionSections, closingHint, groupAction, groupByTask, infoSections, messageParts, notificationDest, openLabel, opensTask, readOnOpen,
} from '../../lib/notificationDisplay'

const NOW = new Date(2026, 11, 26, 15, 0)
const at = (d, h = 10) => new Date(2026, 11, d, h).toISOString()

describe('notificationDest', () => {
  it.each([
    [{ type: 'TASK_COMMENT', projectId: 3, taskId: 9 }, '/proyectos/3?task=9'],
    [{ type: 'TASK_DUE', projectId: null, taskId: null }, '/'],
    [{ type: 'TASK_DUE', projectId: 3, taskId: 9 }, '/proyectos/3?task=9'],
    [{ type: 'WHATSAPP_MESSAGE', projectId: 3, whatsappConversationId: 8 }, '/whatsapp?projectId=3&conversation=8'],
    [{ type: 'WHATSAPP_CONNECTION', projectId: 3 }, '/whatsapp?projectId=3&tab=config'],
    [{ type: 'WHATSAPP_BOT_CHANGED', projectId: 3 }, '/whatsapp?projectId=3&tab=bot'],
    [{ type: 'WHATSAPP_MESSAGE', leadId: 4, whatsappConversationId: 8 }, '/ventas?lead=4'],
    [{ type: 'WHATSAPP_MESSAGE', whatsappConversationId: 8 }, '/ventas?tab=whatsapp&conversation=8'],
    [{ type: 'WHATSAPP_BOT_CAP' }, '/ventas?tab=whatsapp'],
    [{ type: 'CONTENT_CLIENT_COMMENT', projectId: 3, contentPieceId: 5 }, '/contenido?projectId=3&piece=5&pieceTab=comentarios'],
    [{ type: 'CONTENT_APPROVED', projectId: 3, contentPieceId: 5 }, '/contenido?projectId=3&piece=5'],
    [{ type: 'CALENDAR_INVITE', calendarEvent: { date: '2026-12-28' } }, '/calendario?view=semana&date=2026-12-28'],
    [{ type: 'LEGAJO_UPDATED', actor: { id: 6 } }, '/admin/rrhh?tab=personas&userId=6'],
    [{ type: 'FINANCE_EXPORT' }, '/finanzas?tab=facturas'],
    [{ type: 'CHAT_MENTION', projectId: 3 }, null],
  ])('%o → %s', (n, dest) => expect(notificationDest(n)).toBe(dest))

  it('manda al admin a su ruta de Ventas', () => {
    expect(notificationDest({ type: 'LEAD_ASSIGNED', leadId: 4 }, { isAdmin: true })).toBe('/admin/ventas?lead=4')
  })
})

describe('secciones', () => {
  it('lo urgente va primero aunque sea más viejo, el resto por día y lo leído aparte', () => {
    const { sections, seen } = actionSections([
      { id: 1, createdAt: at(26) }, { id: 2, createdAt: at(25, 23) }, { id: 3, createdAt: at(22) },
      { id: 4, createdAt: at(10), urgent: true }, { id: 5, createdAt: at(10) },
      { id: 6, createdAt: at(26), urgent: true, read: true },
    ], NOW)
    expect(sections.map(s => [s.title, s.rows.map(g => g.lead.id)])).toEqual([
      ['Urgente', [4]], ['Hoy', [1]], ['Ayer', [2]], ['Esta semana', [3]], ['Antes', [5]],
    ])
    expect(seen.map(g => g.lead.id)).toEqual([6])
  })

  it('lo informativo se agrupa por proyecto', () => {
    expect(infoSections([{ id: 1, project: { name: 'A' } }, { id: 2 }, { id: 3, project: { name: 'A' } }]).map(s => [s.title, s.rows.length]))
      .toEqual([['A', 2], ['Equipo', 1]])
  })

  it('una pieza de contenido con tarea no se abre como tarea', () => {
    expect(opensTask({ taskId: 1, contentPieceId: 2 })).toBe(false)
    expect(opensTask({ taskId: 1 })).toBe(true)
  })
})

describe('groupByTask', () => {
  const c = (id, taskId, o = {}) => ({ id, type: 'TASK_COMMENT', taskId, action: 'reply', createdAt: at(26), ...o })

  it('junta lo de una tarea y deja lo demás de a uno, en el orden de lo más nuevo', () => {
    const groups = groupByTask([c(5, 1), { id: 4, type: 'LEAD_CREATED', leadId: 9 }, c(3, 1), c(2, 8), { id: 1, type: 'TASK_DELETED', taskId: 1 }])
    expect(groups.map(g => [g.lead.id, g.items.length])).toEqual([[5, 2], [4, 1], [2, 1], [1, 1]])
  })

  it('si una novedad es urgente, la tarea va entera a Urgente y no se repite abajo', () => {
    const { sections } = actionSections([c(3, 1), c(2, 1, { type: 'BLOCKED', urgent: true }), c(1, 2)], NOW)
    expect(sections.map(s => [s.title, s.rows.map(g => g.items.map(n => n.id))])).toEqual([['Urgente', [[3, 2]]], ['Hoy', [[1]]]])
  })

  it('destrabar al agente gana sobre comentar', () => {
    const [g] = groupByTask([c(2, 1), c(1, 1, { type: 'BLOCKED', action: 'unblock' })])
    expect(groupAction(g)).toBe('unblock')
    expect(groupAction({ items: [{ id: 1 }] })).toBeNull()
  })

  it('abrir no da por leído lo que espera una decisión', () => {
    expect(readOnOpen({ items: [c(3, 1), c(2, 1, { selfCloses: true }), c(1, 1, { read: true })] })).toEqual([3])
  })
})

describe('textos', () => {
  it('no repite el nombre en los avisos viejos que ya lo traen', () => {
    expect(messageParts({ actor: { name: 'Ana' }, message: 'Ana solicitó días' }).name).toBeNull()
    expect(messageParts({ actor: { name: 'Ana' }, message: 'solicitó días' }).name).toBe('Ana')
  })

  it.each([
    [{ type: 'TASK_COMMENT', taskId: 1 }, 'Ver tarea', null],
    [{ type: 'WHATSAPP_CONNECTION', projectId: 1, selfCloses: true }, 'Revisar conexión', 'Se cierra sola cuando vuelva la conexión'],
    [{ type: 'TASK_DUE', taskId: null, selfCloses: true }, 'Ver tareas', 'Se cierra sola al completarlas'],
    [{ type: 'CONTENT_CHANGES_REQUESTED', contentPieceId: 1 }, 'Ver pieza', null],
    [{ type: 'WHATSAPP_MESSAGE', leadId: 2 }, 'Abrir chat', null],
  ])('%o', (n, label, hint) => {
    expect(openLabel(n)).toBe(label)
    expect(closingHint(n)).toBe(hint)
  })
})
