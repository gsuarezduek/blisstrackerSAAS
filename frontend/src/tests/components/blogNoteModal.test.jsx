/**
 * Ficha SEO de una nota del blog (Marketing → GEO / SEO → Contenido SEO →
 * Inventario del blog). Se abre encima del inventario y edita sólo lo de SEO,
 * contra las rutas de Marketing — no las de Contenido, que ya no aceptan estos
 * datos.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import BlogNoteModal from '../../components/marketing/BlogNoteModal'

vi.mock('../../api/client', () => ({ default: { get: vi.fn(), patch: vi.fn(), post: vi.fn(), delete: vi.fn() } }))

const state = vi.hoisted(() => ({ user: null, flag: true }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: state.user }) }))
vi.mock('../../hooks/useFeatureFlag', () => ({ useFeatureFlag: () => ({ enabled: state.flag, loading: false }) }))

import api from '../../api/client'

const note = (over = {}) => ({
  id: 10, title: 'Alquiler de autos en Mendoza', status: 'publicado', statusLabel: 'Publicado',
  language: 'es', publishedUrl: 'https://mdz.com/blog/a', publishedAt: null, scheduledDate: null,
  seoKeyword: 'alquiler de autos', seoKeywords: [], owner: null, translations: [],
  seo: null, trend: null, ...over,
})

function renderModal(props = {}) {
  return render(
    <MemoryRouter>
      <BlogNoteModal projectId={7} pieceId={10} canEdit onClose={vi.fn()} onChanged={vi.fn()} {...props} />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  state.user = { id: 1, isAdmin: true, moduleAccess: { marketing: true, contenido: true } }
  state.flag = true
})

describe('BlogNoteModal', () => {
  test('carga la nota desde Marketing y edita contra Marketing', async () => {
    api.get.mockResolvedValue({ data: note() })
    api.patch.mockResolvedValue({ data: note({ language: 'en' }) })

    renderModal()
    expect(await screen.findByText('Alquiler de autos en Mendoza')).toBeInTheDocument()
    expect(api.get).toHaveBeenCalledWith('/marketing/projects/7/blog/notes/10')

    fireEvent.change(screen.getByDisplayValue('Español'), { target: { value: 'en' } })
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/marketing/projects/7/blog/notes/10', { language: 'en' }))
  })

  test('avisa al cerrar que algo cambió, así el inventario se recarga', async () => {
    api.get.mockResolvedValue({ data: note() })
    api.patch.mockResolvedValue({ data: note({ language: 'pt' }) })
    const onChanged = vi.fn()
    const onClose = vi.fn()

    renderModal({ onChanged, onClose })
    await screen.findByText('Alquiler de autos en Mendoza')
    fireEvent.change(screen.getByDisplayValue('Español'), { target: { value: 'pt' } })
    await waitFor(() => expect(api.patch).toHaveBeenCalled())

    fireEvent.click(screen.getByTitle('Cerrar'))
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('"Abrir en Contenido" sólo para quien tiene acceso a Contenido', async () => {
    api.get.mockResolvedValue({ data: note() })
    state.user = { id: 2, isAdmin: false, moduleAccess: { marketing: true, contenido: false } }

    renderModal()
    await screen.findByText('Alquiler de autos en Mendoza')
    expect(screen.queryByText('Abrir en Contenido')).not.toBeInTheDocument()
  })

  test('una pieza sin URL avisa que todavía no entra al inventario', async () => {
    api.get.mockResolvedValue({ data: note({ publishedUrl: null }) })

    renderModal()
    expect(await screen.findByText(/todavía no tiene URL publicada/)).toBeInTheDocument()
  })

  test('saltar a una traducción cambia la nota sin cerrar el modal', async () => {
    api.get
      .mockResolvedValueOnce({ data: note({ translations: [{ id: 11, title: 'Car rental in Mendoza', language: 'en', publishedUrl: null, status: 'publicado' }] }) })
      .mockResolvedValueOnce({ data: note({ id: 11, title: 'Car rental in Mendoza', language: 'en' }) })
    const onClose = vi.fn()

    renderModal({ onClose })
    fireEvent.click(await screen.findByText(/EN · Car rental in Mendoza/))
    await waitFor(() => expect(api.get).toHaveBeenLastCalledWith('/marketing/projects/7/blog/notes/11'))
    expect(onClose).not.toHaveBeenCalled()
  })
  describe('"No aplica"', () => {
    const LOW = { code: 'low_ctr', severity: 'warning', message: 'La mayoría de las consultas parecen navegacionales', data: {} }
    const OVERLAP = { code: 'keyword_overlap', severity: 'info', message: 'Aparece para otra keyword', data: {} }
    const seo = (over = {}) => ({
      matched: true, periodStart: '2026-10-29', periodEnd: '2026-11-25',
      clicks: 0, impressions: 998, ctr: 0, position: 1.85,
      delta: { clicks: 0, impressions: 100, position: 6.4 },
      topQueries: [], alerts: [], dismissedAlerts: [], ...over,
    })

    test('descarta una alerta y después se puede restaurar', async () => {
      api.get.mockResolvedValue({ data: note({ seo: seo({ alerts: [LOW, OVERLAP] }) }) })
      api.post.mockResolvedValue({ data: note({ seo: seo({ alerts: [OVERLAP], dismissedAlerts: [{ code: 'low_ctr', alert: LOW }] }) }) })
      api.delete.mockResolvedValue({ data: note({ seo: seo({ alerts: [LOW, OVERLAP] }) }) })

      renderModal()
      await screen.findByText(LOW.message)
      // El solapamiento no se descarta desde acá: es de Canibalización.
      expect(screen.getAllByText('No aplica')).toHaveLength(1)

      fireEvent.click(screen.getByText('No aplica'))
      await waitFor(() => expect(api.post).toHaveBeenCalledWith('/marketing/projects/7/blog/notes/10/alerts/dismiss', { code: 'low_ctr' }))
      expect(await screen.findByText('Ver ignoradas (1)')).toBeInTheDocument()
      expect(screen.queryByText(LOW.message)).not.toBeInTheDocument()

      fireEvent.click(screen.getByText('Ver ignoradas (1)'))
      fireEvent.click(screen.getByText('Restaurar'))
      await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/marketing/projects/7/blog/notes/10/alerts/low_ctr/dismiss'))
      expect(await screen.findByText(LOW.message)).toBeInTheDocument()
    })

    test('sin permiso de edición no hay "No aplica"', async () => {
      api.get.mockResolvedValue({ data: note({ seo: seo({ alerts: [LOW] }) }) })
      renderModal({ canEdit: false })
      await screen.findByText(LOW.message)
      expect(screen.queryByText('No aplica')).not.toBeInTheDocument()
    })
  })
})
