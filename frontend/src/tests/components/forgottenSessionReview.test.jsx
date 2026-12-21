// Aviso de sesión que quedó corriendo (auditoría 5.7): al entrar, si una tarea quedó
// en curso hasta que la pausó el sistema, se pregunta cuánto se trabajó de verdad.
// Ver components/ForgottenSessionReview.jsx y backend sessionReview.controller.js.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const get = vi.fn()
const patch = vi.fn()
vi.mock('../../api/client', () => ({ default: { get: (...a) => get(...a), patch: (...a) => patch(...a), post: vi.fn(), delete: vi.fn() } }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 7 } }) }))
vi.mock('../../utils/domain', () => ({ isWorkspaceSubdomain: () => true }))

import ForgottenSessionReview from '../../components/ForgottenSessionReview'

const SESSION = {
  id: 31, startedAt: '2026-12-18T13:00:00Z', endedAt: '2026-12-19T03:00:00Z', autoClosed: true,
  minutes: 840, countedMinutes: 600,
  task: { id: 10, description: 'Armar la grilla de enero', project: { id: 1, name: 'Acme' } },
}
const SECOND = { ...SESSION, id: 32, task: { ...SESSION.task, id: 11, description: 'Revisar copies' } }

describe('ForgottenSessionReview', () => {
  beforeEach(() => {
    get.mockReset(); patch.mockReset(); sessionStorage.clear()
    patch.mockResolvedValue({ data: {} })
  })

  it('no muestra nada si no hay sesiones para revisar', async () => {
    get.mockResolvedValue({ data: [] })
    const { container } = render(<ForgottenSessionReview />)
    await waitFor(() => expect(get).toHaveBeenCalledWith('/tasks/sessions/review'))
    expect(container).toBeEmptyDOMElement()
  })

  it('muestra la tarea, cuánto estuvo corriendo y lo que cuenta si no se anota', async () => {
    get.mockResolvedValue({ data: [SESSION] })
    render(<ForgottenSessionReview />)
    expect(await screen.findByText('Una tarea quedó corriendo')).toBeInTheDocument()
    expect(screen.getByText(/Armar la grilla de enero/)).toBeInTheDocument()
    expect(screen.getByText(/14h 0m/)).toBeInTheDocument()
    expect(screen.getByText(/cuenta como 10h 0m/)).toBeInTheDocument()
  })

  it('guarda horas y minutos como minutos y pasa a la siguiente', async () => {
    get.mockResolvedValue({ data: [SESSION, SECOND] })
    const onReviewed = vi.fn()
    window.addEventListener('bliss:session-reviewed', onReviewed)
    render(<ForgottenSessionReview />)
    await screen.findByText(/Armar la grilla/)
    fireEvent.change(screen.getByLabelText('Horas'), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText('Minutos'), { target: { value: '30' } })
    fireEvent.click(screen.getByText('Guardar'))
    await waitFor(() => expect(patch).toHaveBeenCalledWith('/tasks/sessions/31/review', { minutes: 150 }))
    expect(await screen.findByText(/Revisar copies/)).toBeInTheDocument()
    expect(onReviewed).toHaveBeenCalled()
    window.removeEventListener('bliss:session-reviewed', onReviewed)
  })

  it('no deja anotar más de lo que estuvo corriendo', async () => {
    get.mockResolvedValue({ data: [SESSION] })
    render(<ForgottenSessionReview />)
    await screen.findByText(/Armar la grilla/)
    fireEvent.change(screen.getByLabelText('Horas'), { target: { value: '15' } })
    fireEvent.click(screen.getByText('Guardar'))
    expect(await screen.findByText(/No puede ser más que 14h 0m/)).toBeInTheDocument()
    expect(patch).not.toHaveBeenCalled()
  })

  it('"Estuvo bien así" confirma sin cambiar el tiempo', async () => {
    get.mockResolvedValue({ data: [SESSION] })
    render(<ForgottenSessionReview />)
    fireEvent.click(await screen.findByText('Estuvo bien así'))
    await waitFor(() => expect(patch).toHaveBeenCalledWith('/tasks/sessions/31/review', { keep: true }))
  })

  it('"Ahora no" la saltea en esta pestaña sin guardar nada', async () => {
    get.mockResolvedValue({ data: [SESSION] })
    const { unmount } = render(<ForgottenSessionReview />)
    fireEvent.click(await screen.findByText(/Ahora no/))
    expect(patch).not.toHaveBeenCalled()
    expect(screen.queryByText(/Armar la grilla/)).toBeNull()
    unmount()
    // Al volver a montar (otra pantalla) no la vuelve a preguntar en esta pestaña.
    const { container } = render(<ForgottenSessionReview />)
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    expect(container).toBeEmptyDOMElement()
  })
})
