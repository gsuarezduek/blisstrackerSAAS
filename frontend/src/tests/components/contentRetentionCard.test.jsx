import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import ContentRetentionCard from '../../components/contentRetention/ContentRetentionCard'
import ContentRetentionBanner from '../../components/contentRetention/ContentRetentionBanner'
import { purgeConfirmMessage } from '../../components/contentRetention/contentRetentionText'

vi.mock('../../api/client', () => ({
  default: { get: vi.fn(), post: vi.fn(), defaults: { baseURL: 'http://api.test/api' } },
}))
import api from '../../api/client'

const MB = 1024 * 1024
const project = (over = {}) => ({
  projectId: 5, name: 'Cliente A', projectActive: true, bytes: 300 * MB, files: 12, pieces: 4,
  parts: [{ part: 1, label: 'Enero 2026 – Diciembre 2026', files: 6, bytes: 150 * MB, downloaded: false }],
  purgedAt: null, purgedByName: null, purgedBytes: 0, ...over,
})
const active = (projects = [project()]) => ({
  active: true, year: 2027, dataYear: 2026,
  noticeSentAt: '2027-01-02T11:00:00Z', purgeAfter: '2027-02-01T03:00:00Z',
  totals: { bytes: 300 * MB, files: 12, projects: 1, purgedBytes: 0 },
  projects,
})

describe('ContentRetentionCard', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('sin limpieza en curso ni reciente no muestra nada', async () => {
    api.get.mockResolvedValue({ data: { active: false, last: null } })
    const { container } = render(<ContentRetentionCard />)
    await waitFor(() => expect(api.get).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })

  it('muestra fecha, tamaño total y el detalle por proyecto', async () => {
    api.get.mockResolvedValue({ data: active() })
    render(<ContentRetentionCard />)
    expect(await screen.findByText(/1 de febrero/)).toBeInTheDocument()
    expect(screen.getByText(/Se van a borrar 300\.0 MB en 12 archivos de 1 proyecto/)).toBeInTheDocument()
    expect(screen.getByText('Cliente A')).toBeInTheDocument()
    expect(screen.getByText(/Lo que se subió directo a la Nube no se toca/)).toBeInTheDocument()
  })

  it('descargar pide el link y lo abre como descarga nativa (no como blob)', async () => {
    api.get.mockResolvedValue({ data: active() })
    api.post.mockResolvedValue({ data: { url: '/public/content-retention/zip?token=abc' } })
    const clicks = []
    const orig = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function () { clicks.push(this.href) }
    try {
      render(<ContentRetentionCard />)
      fireEvent.click(await screen.findByRole('button', { name: 'Descargar ZIP' }))
      await waitFor(() => expect(clicks).toEqual(['http://api.test/api/public/content-retention/zip?token=abc']))
      expect(api.post).toHaveBeenCalledWith('/workspaces/current/content-retention/projects/5/download-link', { part: 1 })
      expect(await screen.findByRole('button', { name: 'Descargar de nuevo' })).toBeInTheDocument()
    } finally {
      HTMLAnchorElement.prototype.click = orig
    }
  })

  it('borrar ahora confirma (avisando si falta descargar) y recarga', async () => {
    api.get.mockResolvedValueOnce({ data: active() })
      .mockResolvedValueOnce({ data: active([project({ files: 0, bytes: 0, parts: [], purgedAt: '2027-01-10', purgedByName: 'Ana', purgedBytes: 300 * MB })]) })
    api.post.mockResolvedValue({ data: { bytes: 300 * MB, files: 12 } })
    render(<ContentRetentionCard />)
    fireEvent.click(await screen.findByRole('button', { name: 'Borrar ahora' }))
    expect(screen.getByText(/Todavía no descargaste el ZIP/)).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: 'Borrar ahora' }).at(-1))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/workspaces/current/content-retention/projects/5/purge'))
    expect(await screen.findByText(/Borrado por Ana/)).toBeInTheDocument()
  })
})

describe('purgeConfirmMessage', () => {
  it('con todo descargado no agrega advertencia', () => {
    const p = project({ parts: [{ part: 1, downloaded: true }] })
    expect(purgeConfirmMessage(p, 2026)).toMatch(/^Se borran 300\.0 MB en 12 archivos/)
  })
  it('con varias partes cuenta las que faltan', () => {
    const p = project({ parts: [{ part: 1, downloaded: true }, { part: 2, downloaded: false }, { part: 3, downloaded: false }] })
    expect(purgeConfirmMessage(p, 2026)).toMatch(/^Todavía no descargaste 2 de las 3 partes del ZIP/)
  })
})

describe('ContentRetentionBanner', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('a un admin le avisa con fecha y tamaño, y lleva a Preferencias', async () => {
    api.get.mockResolvedValue({ data: active() })
    render(<MemoryRouter><ContentRetentionBanner isAdmin /></MemoryRouter>)
    expect(await screen.findByText(/El 1 de febrero se borran 300\.0 MB/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Descargar o borrar ahora' }))
      .toHaveAttribute('href', '/preferences?tab=global#limpieza-contenido')
  })

  it('a quien no es admin no le pide nada al servidor', () => {
    render(<MemoryRouter><ContentRetentionBanner isAdmin={false} /></MemoryRouter>)
    expect(api.get).not.toHaveBeenCalled()
  })
})
