// Mailing → Configuración: la tarjeta "Plan de Resend" muestra el plan deducido y
// el consumo en vivo, y explica por qué no se ve con una key de solo envío.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'

const get = vi.fn()
vi.mock('../../api/client', () => ({ default: { get: (...a) => get(...a), post: vi.fn(), put: vi.fn() } }))

import MailingConfigPanel from '../../components/marketing/mailing/MailingConfigPanel'

const CONFIG = {
  provider: 'resend', configured: true, status: 'active', credentialsHint: 're_…1234',
  fromEmail: 'hola@cliente.com', dailyLimit: 500, sendWindowStart: '09:00', sendWindowEnd: '20:00',
  webhookConfigured: true, lastVerifiedAt: '2026-12-04T12:00:00.000Z',
}

function mockApi(usage) {
  get.mockImplementation(url => Promise.resolve({ data: String(url).endsWith('/config/usage') ? usage : CONFIG }))
}

describe('Plan de Resend', () => {
  beforeEach(() => get.mockReset())

  it('plan gratuito: consumo del mes y del día, y aviso del tope de 100', async () => {
    mockApi({
      supported: true, ok: true,
      usage: {
        plan: 'free',
        daily: { limit: 100, used: 4, resetsAt: '2026-12-05T00:00:00.000Z' },
        monthly: { limit: 3000, used: 1240, resetsAt: '2027-01-01T00:00:00.000Z' },
      },
    })
    render(<MailingConfigPanel projectId={7} />)
    expect(await screen.findByText('Gratuito')).toBeInTheDocument()
    expect(screen.getByText('1.240 de 3.000')).toBeInTheDocument()
    expect(screen.getByText('4 de 100')).toBeInTheDocument()
    expect(screen.getByText(/permite 100 mails por día/)).toBeInTheDocument()
    expect(get).toHaveBeenCalledWith('/marketing/projects/7/mailing/config/usage')
  })

  it('plan pago: sin barra diaria', async () => {
    mockApi({ supported: true, ok: true, usage: { plan: 'paid', daily: { limit: null, used: 900 }, monthly: { limit: 50000, used: 20000 } } })
    render(<MailingConfigPanel projectId={7} />)
    expect(await screen.findByText('Pago')).toBeInTheDocument()
    expect(screen.getByText('20.000 de 50.000')).toBeInTheDocument()
    expect(screen.queryByText('Hoy')).not.toBeInTheDocument()
  })

  it('key de solo envío: explica que hace falta acceso completo', async () => {
    mockApi({ supported: true, ok: false, restricted: true, error: 'restricted' })
    render(<MailingConfigPanel projectId={7} />)
    expect(await screen.findByText(/key es de solo envío: Resend no deja leer el plan/)).toBeInTheDocument()
  })
})
