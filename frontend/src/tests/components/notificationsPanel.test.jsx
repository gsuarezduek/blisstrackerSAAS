import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const { handlers, socket } = vi.hoisted(() => {
  const handlers = {}
  return { handlers, socket: { on: (e, f) => { handlers[e] = f }, off: e => { delete handlers[e] } } }
})
vi.mock('../../api/client', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 1, isAdmin: true } }) }))
vi.mock('../../context/WorkspaceContext', () => ({ useWorkspace: () => ({ slug: 'bliss' }) }))
vi.mock('../../lib/socket', () => ({ connectSocket: () => socket }))

import api from '../../api/client'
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

  it('tildar una la saca de pendientes y baja el número', async () => {
    mount()
    await screen.findByText('bloqueó la landing')
    fireEvent.click(screen.getAllByRole('button', { name: 'Marcar como leída' })[0])
    expect(api.post).toHaveBeenCalledWith('/notifications/read', { ids: [2] })
    await waitFor(() => expect(screen.getByTestId('count').textContent).toBe('1'))
    expect(screen.queryByText('bloqueó la landing')).toBeNull()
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
