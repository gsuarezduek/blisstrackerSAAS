/**
 * En un proyecto privado, el backend rechaza (400) un responsable de to-do que no es
 * del equipo. El cambio de responsable es optimista: si se rechaza, el selector vuelve
 * al responsable anterior y se muestra el motivo, en vez de dejar a la persona como
 * asignada con un error genérico.
 */
import { describe, test, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../../api/client', () => ({ default: { get: vi.fn(), patch: vi.fn() } }))
// Fuera del alcance de este test (piden auth, sockets de colaboración, etc.).
vi.mock('../../components/CollaborativeRichTextEditor', () => ({ default: () => null }))
vi.mock('../../components/HowToButton', () => ({ default: () => null }))
vi.mock('../../components/meetings/MeetingAutoSummaryTest', () => ({ default: () => null }))
import api from '../../api/client'
import ProjectMeetings from '../../components/meetings/ProjectMeetings'

const MEETING = {
  id: 7, date: '2026-12-06', type: 'internal', title: 'Semanal', notes: '',
  startedAt: '2026-12-06T13:00:00Z', endedAt: '2026-12-06T13:30:00Z', durationMins: 30,
  participants: [], todos: [{ id: 4, title: 'Mandar propuesta', ownerId: 3, done: false, taskId: null }],
}
const MEMBERS = [
  { id: 3, name: 'Bruno', avatar: null, inTeam: true },
  { id: 9, name: 'Zoe', avatar: null, inTeam: false },
]

describe('to-do de una reunión: responsable rechazado', () => {
  test('vuelve al anterior y muestra el error del backend', async () => {
    api.get.mockImplementation((url) => Promise.resolve(url.endsWith('/meetings')
      ? { data: { meetings: [MEETING], total: 1, members: MEMBERS } }
      : { data: { available: false } }))
    api.patch.mockRejectedValue({ response: { data: { error: 'Este proyecto es privado: la persona asignada debe ser del equipo del proyecto' } } })

    render(<ProjectMeetings projectId={5} canEdit deepLinkMeetingId={7} />)
    const select = await screen.findByDisplayValue('Bruno')

    fireEvent.change(select, { target: { value: '9' } })

    expect(await screen.findByText(/la persona asignada debe ser del equipo/)).toBeInTheDocument()
    await waitFor(() => expect(select.value).toBe('3'))
  })
})
