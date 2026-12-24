import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import CanibalizacionTab from '../../components/marketing/CanibalizacionTab'

vi.mock('../../api/client', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))

import api from '../../api/client'

// Aviso de sugerencias de marca sin confirmar: hasta que alguien confirma un término,
// sus búsquedas se analizan como canibalización. El aviso invita a revisar; nunca
// confirma nada solo.
function mockApi(suggestions) {
  api.get.mockImplementation(url => {
    if (url.includes('/cannibal/brand-terms')) {
      return Promise.resolve({ data: { terms: ['mdzrentacar'], brandUrl: null, suggestions } })
    }
    return Promise.resolve({ data: { reports: [] } })
  })
}

describe('CanibalizacionTab — sugerencias de marca pendientes', () => {
  beforeEach(() => vi.clearAllMocks())

  it('avisa cuando hay sugerencias sin confirmar, nombrando la de más volumen', async () => {
    mockApi([
      { term: 'mdz rent a car', impressions: 565, doubtful: false },
      { term: 'mdz rentacar mendoza', impressions: 40, doubtful: false },
    ])
    render(<CanibalizacionTab projectId={2} />)
    expect(await screen.findByText(/Hay 2 búsquedas que parecen de tu marca/)).toBeInTheDocument()
    expect(screen.getByText('"mdz rent a car"')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Revisar' })).toBeInTheDocument()
    expect(api.put).not.toHaveBeenCalled()
  })

  it('las dudosas no disparan el aviso', async () => {
    mockApi([{ term: 'kai', impressions: 300, doubtful: true }])
    render(<CanibalizacionTab projectId={2} />)
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(expect.stringContaining('brand-terms?suggest=1')))
    expect(screen.queryByText(/parecen de tu marca/)).not.toBeInTheDocument()
  })

  it('sin sugerencias no hay aviso', async () => {
    mockApi([])
    render(<CanibalizacionTab projectId={2} />)
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(expect.stringContaining('brand-terms?suggest=1')))
    expect(screen.queryByText(/parecen de tu marca/)).not.toBeInTheDocument()
  })
})
