import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const { handlers, socket } = vi.hoisted(() => {
  const handlers = {}
  return { handlers, socket: { on: (e, f) => { handlers[e] = f }, off: e => { delete handlers[e] } } }
})
vi.mock('../../api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 1, isAdmin: true } }) }))
vi.mock('../../context/WorkspaceContext', () => ({ useWorkspace: () => ({ slug: 'bliss' }) }))
vi.mock('../../hooks/useNavCounts', () => ({ notifyNavCountsChanged: vi.fn() }))
vi.mock('../../lib/socket', () => ({ connectSocket: () => socket }))

import api from '../../api/client'
import { notifyNavCountsChanged } from '../../hooks/useNavCounts'
import useNotifications, { resetNotificationsCache } from '../../hooks/useNotifications'
import NotificationsPanel from '../../components/notifications/NotificationsPanel'

const now = () => new Date().toISOString()
const base = { read: false, urgent: false, bucket: 'action', actor: { id: 2, name: 'Ana', avatar: null }, project: { id: 7, name: 'Acme' }, projectId: 7 }
const LIST = [
  { ...base, id: 1, type: 'TASK_COMMENT', message: 'comentó algo', taskId: 55, createdAt: now() },
  { ...base, id: 2, type: 'BLOCKED', message: 'bloqueó la landing', taskId: 56, urgent: true, createdAt: now() },
  { ...base, id: 3, type: 'COMPLETED', message: 'completó el banner', bucket: 'info', taskId: 57, createdAt: now() },
  { ...base, id: 4, type: 'TASK_MENTION', message: 'te mencionó antes', read: true, taskId: 58, createdAt: now() },
]

const onClose = vi.fn()
function Harness() {
  const data = useNotifications()
  return <><output data-testid="count">{data.count}</output><NotificationsPanel {...data} onClose={onClose} /></>
}
const mount = () => render(<MemoryRouter><Harness /></MemoryRouter>)

beforeEach(() => {
  vi.clearAllMocks()
  resetNotificationsCache()
  api.get.mockImplementation(url => Promise.resolve({ data: url === '/search' ? { tasks: [{ id: 55, description: 'x' }] } : LIST }))
  api.post.mockResolvedValue({ data: { ok: true } })
})

describe('NotificationsPanel', () => {
  it('muestra lo urgente primero, cuenta solo "Para vos" y no marca nada al abrir', async () => {
    mount()
    await screen.findByText('bloqueó la landing')
    expect(screen.getAllByRole('heading', { level: 3 }).map(h => h.textContent)).toEqual(['Urgente', 'Hoy'])
    expect(screen.getByTestId('count').textContent).toBe('2')
    expect(screen.queryByText('completó el banner')).toBeNull()
    expect(screen.queryByText('te mencionó antes')).toBeNull() // en "Ya leídas", plegado
    expect(api.post).not.toHaveBeenCalled()
  })

  it('"Listo" la saca de pendientes y baja el número, y se puede deshacer', async () => {
    mount()
    await screen.findByText('bloqueó la landing')
    fireEvent.click(screen.getAllByRole('button', { name: 'Listo' })[0])
    expect(api.post).toHaveBeenCalledWith('/notifications/read', { ids: [2] })
    await waitFor(() => expect(screen.getByTestId('count').textContent).toBe('1'))
    expect(screen.queryByText('bloqueó la landing')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Deshacer' }))
    expect(await screen.findByText('bloqueó la landing')).toBeTruthy()
    expect(api.post).toHaveBeenLastCalledWith('/notifications/unread', { ids: [2] })
    expect(screen.getByTestId('count').textContent).toBe('2')
  })

  it('"Para enterarte" se marca leída al verla, una sola vez aunque falle el guardado', async () => {
    api.post.mockRejectedValue(new Error('red'))
    mount()
    await screen.findByText('bloqueó la landing')
    fireEvent.click(screen.getByRole('button', { name: /Para enterarte/ }))
    expect(await screen.findByText('completó el banner')).toBeTruthy()
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    expect(api.post.mock.calls).toEqual([['/notifications/read', { ids: [3] }]])
  })

  it('una tarea se abre en el lugar, sin cerrar el panel', async () => {
    const opened = vi.fn()
    window.addEventListener('bliss:open-task', opened)
    mount()
    fireEvent.click(await screen.findByText('comentó algo'))
    await waitFor(() => expect(opened).toHaveBeenCalled())
    window.removeEventListener('bliss:open-task', opened)
    expect(opened.mock.calls[0][0].detail.id).toBe(55)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('si la tarea no se encuentra, va al proyecto y cierra', async () => {
    mount()
    fireEvent.click(await screen.findByText('bloqueó la landing'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('un aviso por socket vuelve a pedir la lista', async () => {
    mount()
    await screen.findByText('bloqueó la landing')
    const calls = () => api.get.mock.calls.filter(c => c[0] === '/notifications').length
    const before = calls()
    act(() => { handlers['notification:changed']({ workspaceId: 1 }) })
    await waitFor(() => expect(calls()).toBe(before + 1), { timeout: 2000 })
  })
})

describe('resolver desde el panel', () => {
  const show = (...items) => api.get.mockResolvedValue({ data: items.map(n => ({ ...base, createdAt: now(), ...n })) })
  const click = name => fireEvent.click(screen.getByRole('button', { name }))
  const type = text => fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })

  it('agrupa las novedades de una tarea en una fila que cuenta uno, y responder las cierra todas', async () => {
    const c = { type: 'TASK_COMMENT', taskId: 55, taskTitle: 'Rediseño de la home', action: 'reply' }
    show({ ...c, id: 1, message: 'comentó en "x"', excerpt: '¿Va con foto?' }, { ...c, id: 2, message: 'comentó en "x"', excerpt: 'Subí la versión 2' })
    mount()
    expect(await screen.findByText('Rediseño de la home')).toBeTruthy()
    expect(screen.getByText(/2 novedades/)).toBeTruthy()
    expect(screen.getByText('¿Va con foto?')).toBeTruthy()
    expect(screen.getByTestId('count').textContent).toBe('1')
    click('Responder')
    click('Enviar')
    expect(screen.getByRole('alert').textContent).toMatch(/Escribí tu respuesta/)
    expect(api.post).not.toHaveBeenCalled()
    type('Sí, con foto')
    click('Enviar')
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/notifications/read', { ids: [1, 2] }))
    expect(api.post).toHaveBeenCalledWith('/tasks/55/comments', { text: 'Sí, con foto' })
    expect(screen.getByText('Respuesta enviada')).toBeTruthy()
  })

  it('si no se pudo guardar lo dice, y no pierde lo escrito aunque se cierre el panel', async () => {
    api.patch.mockRejectedValue({ response: { data: { error: 'Agregá la tarea al día primero para desbloquearla.' } } })
    show({ id: 1, type: 'BLOCKED', taskId: 60, message: 'bloqueó', action: 'unblock', selfCloses: true })
    const { unmount } = mount()
    await screen.findByText('bloqueó')
    click('Responder')
    type('Usá la cuenta nueva')
    click('Responder y desbloquear')
    expect((await screen.findByRole('alert')).textContent).toMatch(/Agregá la tarea al día/)
    expect(api.patch).toHaveBeenCalledWith('/tasks/60/unblock', { reply: 'Usá la cuenta nueva' })
    unmount()
    mount()
    expect((await screen.findByRole('textbox')).value).toBe('Usá la cuenta nueva')
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(onClose).not.toHaveBeenCalled() // Escape cancela la respuesta, no el panel
  })

  const leave = {
    id: 1, type: 'VACATION_REQUEST', message: 'solicitó días', project: null, projectId: null, vacationRequestId: 9, action: 'leave', selfCloses: true,
    review: { balance: { from: 3, to: -2, unit: 'días de vacaciones' }, overlaps: ['Luis'], note: 'Viaje' },
  }

  it('aprobar muestra antes el saldo y quién coincide; rechazar exige el motivo', async () => {
    api.patch.mockResolvedValue({ data: {} })
    show(leave)
    mount()
    expect(await screen.findByText(/Saldo: 3 → -2.*queda negativo/)).toBeTruthy()
    expect(screen.getByText(/Coincide con la licencia de Luis/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Listo' })).toBeNull()
    click('Rechazar')
    click('Rechazar solicitud')
    expect(screen.getByRole('alert').textContent).toMatch(/motivo/)
    expect(api.patch).not.toHaveBeenCalled()
    click('Cancelar')
    click('Aprobar')
    await screen.findByText('Solicitud aprobada')
    expect(api.patch).toHaveBeenCalledWith('/vacation/admin/requests/9', { status: 'approved', reviewNote: '' })
    expect(notifyNavCountsChanged).toHaveBeenCalled()
  })

  it('si ya la decidió otra persona, lo dice y la saca', async () => {
    api.patch.mockRejectedValue({ response: { status: 409 } })
    show(leave)
    mount()
    await screen.findByText('solicitó días')
    click('Aprobar')
    expect(await screen.findByText('Ya la había resuelto otra persona')).toBeTruthy()
    expect(api.post).toHaveBeenCalledWith('/notifications/read', { ids: [1] })
  })

  it('responde una invitación, y abrirla sin responder no la da por leída', async () => {
    show({ id: 1, type: 'CALENDAR_INVITE', message: 'te invitó', calendarEventId: 4, calendarEvent: { id: 4, date: '2026-12-28', recurrenceId: 2 }, action: 'invite', selfCloses: true })
    mount()
    fireEvent.click(await screen.findByText('te invitó'))
    expect(api.post).not.toHaveBeenCalled()
    expect(screen.getByText(/toda la serie/)).toBeTruthy()
    click('No puedo')
    await screen.findByText('Avisamos que no podés')
    expect(api.post).toHaveBeenCalledWith('/calendar/events/4/respond', { status: 'declined' })
  })
})
