// GEO de un competidor (Marketing → GEO / SEO → Diagnóstico). Ver
// "GEO de un competidor" en docs/claude/marketing-geo-seo.md.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import CompetitorCompare from '../../components/marketing/geo/CompetitorCompare'

vi.mock('../../api/client', () => ({
  default: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
}))
import api from '../../api/client'

const BASE = '/marketing/projects/7/geo/competitor-audits'

const COMPLETED = {
  id: 5, competitorName: 'Rival SA', url: 'https://rival.com/', status: 'completed', score: 72,
  createdAt: '2026-11-20T12:00:00.000Z',
  ownAudit: { id: 2, score: 60, createdAt: '2026-11-01T12:00:00.000Z' },
  ownSiteRead: true,
  findings: [{ severity: 'high', title: 'Sin autoría', description: 'No firma las notas' }],
  comparison: {
    scores: {
      score: { own: 60, competitor: 72, delta: 12 },
      components: [{ key: 'eeat', own: 50, competitor: 60, delta: 10 }],
    },
    signals: {
      rows: [
        { key: 'hasAuthor', label: 'Autoría visible', kind: 'bool', own: true, competitor: false, advantage: 'own' },
        { key: 'hasFaq', label: 'Sección de preguntas frecuentes', kind: 'bool', own: false, competitor: true, advantage: 'competitor', task: 'Agregar una sección de preguntas frecuentes con respuestas directas' },
      ],
      schemaTypes: { both: ['Organization'], onlyOwn: [], onlyCompetitor: ['FAQPage'] },
      summary: { competitorAhead: 1, ownAhead: 1 },
    },
    pagesCrawled: { own: 4, competitor: 3 },
  },
}

function mockGets({ competitors = [], list = [], detail = COMPLETED } = {}) {
  api.get.mockImplementation(path => {
    if (path.endsWith('/visibility/competitors')) return Promise.resolve({ data: competitors })
    if (path === BASE) return Promise.resolve({ data: list })
    return Promise.resolve({ data: detail })
  })
}

beforeEach(() => vi.clearAllMocks())

describe('CompetitorCompare', () => {
  it('abre la última comparación: score lado a lado, la señal en la que va atrás primero y con tarea', async () => {
    mockGets({ list: [{ id: 5, competitorName: 'Rival SA', status: 'completed', score: 72, createdAt: COMPLETED.createdAt }] })
    const onCreateTask = vi.fn()
    render(<CompetitorCompare projectId="7" onCreateTask={onCreateTask} />)

    const table = await screen.findByTestId('competitor-signals')
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows[0]).toHaveTextContent('Sección de preguntas frecuentes')
    expect(screen.getAllByText('60').length).toBeGreaterThan(0)
    expect(screen.getAllByText('72').length).toBeGreaterThan(0)
    expect(screen.getByText('FAQPage')).toBeInTheDocument()

    fireEvent.click(within(rows[0]).getByText('+ tarea'))
    expect(onCreateTask).toHaveBeenCalledWith('Agregar una sección de preguntas frecuentes con respuestas directas')
    // La ventaja propia no ofrece tarea.
    expect(within(rows[1]).queryByText('+ tarea')).toBeNull()
  })

  it('compara contra un competidor de Visibilidad IA elegido del selector', async () => {
    mockGets({ competitors: [{ id: 3, name: 'Rival SA', domain: 'rival.com' }, { id: 4, name: 'Sin dominio', domain: null }] })
    api.post.mockResolvedValue({ data: { auditId: 5 } })
    render(<CompetitorCompare projectId="7" onCreateTask={() => {}} />)

    const select = await screen.findByLabelText('Competidor')
    // El que no tiene dominio no se puede analizar: no se ofrece.
    expect(within(select).queryByText(/Sin dominio/)).toBeNull()
    fireEvent.click(screen.getByText('Comparar'))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(BASE, { competitorId: 3 }))
  })

  it('con "Otra URL" manda la URL pegada y avisa si falta', async () => {
    mockGets()
    api.post.mockResolvedValue({ data: { auditId: 5 } })
    render(<CompetitorCompare projectId="7" onCreateTask={() => {}} />)

    fireEvent.click(await screen.findByText('Comparar'))
    expect(await screen.findByText(/Pegá la URL/)).toBeInTheDocument()
    expect(api.post).not.toHaveBeenCalled()

    fireEvent.change(screen.getByPlaceholderText('https://competidor.com'), { target: { value: 'rival.com' } })
    fireEvent.click(screen.getByText('Comparar'))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(BASE, { url: 'rival.com', name: undefined }))
  })

  it('sin diagnóstico propio lo dice en vez de mostrar un score', async () => {
    mockGets({
      list: [{ id: 5, competitorName: 'Rival SA', status: 'completed', score: 72, createdAt: COMPLETED.createdAt }],
      detail: { ...COMPLETED, ownAudit: null, comparison: { ...COMPLETED.comparison, scores: { ...COMPLETED.comparison.scores, score: { own: null, competitor: 72, delta: null } } } },
    })
    render(<CompetitorCompare projectId="7" onCreateTask={() => {}} />)
    expect(await screen.findByText(/Sin diagnóstico propio todavía/)).toBeInTheDocument()
  })
})
