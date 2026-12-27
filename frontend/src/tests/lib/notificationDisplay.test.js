import { describe, it, expect } from 'vitest'
import { actionSections, infoSections, notificationDest, opensTask } from '../../lib/notificationDisplay'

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
    expect(sections.map(s => [s.title, s.items.map(n => n.id)])).toEqual([
      ['Urgente', [4]], ['Hoy', [1]], ['Ayer', [2]], ['Esta semana', [3]], ['Antes', [5]],
    ])
    expect(seen.map(n => n.id)).toEqual([6])
  })

  it('lo informativo se agrupa por proyecto', () => {
    expect(infoSections([{ id: 1, project: { name: 'A' } }, { id: 2 }, { id: 3, project: { name: 'A' } }]).map(s => [s.title, s.items.length]))
      .toEqual([['A', 2], ['Equipo', 1]])
  })

  it('una pieza de contenido con tarea no se abre como tarea', () => {
    expect(opensTask({ taskId: 1, contentPieceId: 2 })).toBe(false)
    expect(opensTask({ taskId: 1 })).toBe(true)
  })
})
