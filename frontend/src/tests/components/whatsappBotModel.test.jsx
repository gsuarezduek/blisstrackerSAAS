// Bot de WhatsApp: pestaña "Modelo y costo" (WhatsappBotModelPanel) y el
// modelo elegido viajando al guardar y al playground, con el costo de cada
// respuesta de prueba (WhatsappBotConfigModal).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const get = vi.fn()
const put = vi.fn()
const post = vi.fn()
vi.mock('../../api/client', () => ({
  default: { get: (...a) => get(...a), put: (...a) => put(...a), post: (...a) => post(...a), delete: vi.fn() },
}))
vi.mock('../../context/WorkspaceContext', () => ({
  useWorkspace: () => ({ workspace: { timezone: 'America/Argentina/Buenos_Aires' } }),
}))

import WhatsappBotConfigModal from '../../components/ventas/WhatsappBotConfigModal'
import { fmtUsd, usageLine } from '../../components/ventas/WhatsappBotModelPanel'

const MODELS = {
  current: 'haiku-4-5',
  profile: { inputTokens: 1500, outputTokens: 150, cacheWriteTokens: 0, cacheReadTokens: 6000, source: 'real', sampleSize: 42 },
  models: [
    { key: 'haiku-5-5', name: 'Claude Haiku 5.5', description: 'El más barato', prices: { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 }, thinks: false, costPer1000Usd: 0.285 },
    { key: 'haiku-4-5', name: 'Claude Haiku 4.5', description: 'El de siempre', prices: { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 }, thinks: false, costPer1000Usd: 2.85 },
    { key: 'sonnet-5-6', name: 'Claude Sonnet 5.6', description: 'Más criterio', prices: { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 }, thinks: true, costPer1000Usd: 5.1 },
  ],
}

const zeroTokens = { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 }
const USAGE = {
  month: '2026-12',
  ai: {
    month: '2026-12',
    tokens: { inputTokens: 300000, outputTokens: 30000, cacheWriteTokens: 0, cacheReadTokens: 1200000 },
    cost: { input: 0.3, output: 0.15, cacheWrite: 0, cacheRead: 0.12, total: 0.57 },
    byService: {
      whatsapp_bot: { calls: 200, tokens: zeroTokens, costUsd: 0.5 },
      whatsapp_bot_test: { calls: 10, tokens: zeroTokens, costUsd: 0.07 },
      whatsapp_bot_document: { calls: 0, tokens: zeroTokens, costUsd: 0 },
    },
  },
  meta: {
    month: '2026-12', ratesConfigured: false, ratesDate: null, freeServiceMessages: 1000, totalUsd: 0,
    accounts: [{
      accountId: 1,
      service: { delivered: 1100, freeWindow: 5, freeTier: 1000, billable: 95, costUsd: 0 },
      templates: { MARKETING: { delivered: 3, freeWindow: 0, billable: 3, costUsd: 0 }, UTILITY: { delivered: 0, freeWindow: 0, billable: 0, costUsd: 0 }, AUTHENTICATION: { delivered: 0, freeWindow: 0, billable: 0, costUsd: 0 } },
      templatesWithoutCategory: 1, totalUsd: 0,
    }],
  },
  budget: { used: 250000, limit: 1000000, pct: 25, exceeded: false, status: 'ok' },
}

const CONFIG = { enabled: true, prompt: 'Sos el bot', blockedWords: [], escalationWords: [], examples: [], handoffMessage: '', model: 'haiku-4-5' }

beforeEach(() => {
  vi.clearAllMocks()
  get.mockImplementation(url => {
    if (url === '/whatsapp/bot/models') return Promise.resolve({ data: MODELS })
    if (url === '/whatsapp/bot/usage') return Promise.resolve({ data: USAGE })
    return Promise.resolve({ data: [] })
  })
  put.mockImplementation((_, body) => Promise.resolve({ data: body }))
})

function openModelTab() {
  render(<WhatsappBotConfigModal config={CONFIG} onClose={vi.fn()} onSaved={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Modelo y costo' }))
}

describe('formatos', () => {
  it('fracciones de centavo con 4 decimales', () => {
    expect(fmtUsd(0.0002)).toBe('USD 0,0002')
    expect(fmtUsd(2.85)).toBe('USD 2,85')
  })

  it('línea de consumo de una respuesta de prueba', () => {
    expect(usageLine({ calls: 1, inputTokens: 1000, outputTokens: 100, cacheReadTokens: 5000, costUsd: 0.0002 }))
      .toBe('1.000 entrada · 5.000 caché · 100 salida · USD 0,0002')
    expect(usageLine({ calls: 2, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, costUsd: 0 })).toContain('2 llamadas')
  })
})

describe('pestaña Modelo y costo', () => {
  it('muestra cada modelo con su costo cada 1.000 respuestas y el perfil real', async () => {
    openModelTab()
    expect(await screen.findByText('≈ USD 0,29 cada 1.000 respuestas')).toBeInTheDocument()
    expect(screen.getByText('≈ USD 2,85 cada 1.000 respuestas')).toBeInTheDocument()
    expect(screen.getByText(/últimas 42 respuestas reales/)).toBeInTheDocument()
    // Solo los modelos que piensan llevan la advertencia.
    expect(screen.getAllByText(/el costo real puede ser bastante mayor/)).toHaveLength(1)
  })

  it('el consumo del mes: IA por tipo de token y la estimación de Meta, avisando que faltan tarifas', async () => {
    openModelTab()
    expect(await screen.findByText('IA USD 0,57 · Meta ≈ USD 0,00')).toBeInTheDocument()
    expect(screen.getByText('Respuestas a clientes: 200 llamadas · USD 0,50')).toBeInTheDocument()
    expect(screen.queryByText(/Resumen de documentos/)).not.toBeInTheDocument()
    expect(screen.getByText(/1\.100 \(1\.005 gratis, 95 se cobran\)/)).toBeInTheDocument()
    expect(screen.getByText(/tarifas de Meta todavía no están cargadas/)).toBeInTheDocument()
    expect(screen.getByText(/1 plantillas sin categoría/)).toBeInTheDocument()
    expect(screen.getByText(/250\.000 de 1\.000\.000 tokens \(25%\)/)).toBeInTheDocument()
    expect(get).toHaveBeenCalledWith('/whatsapp/bot/usage', { params: { month: expect.stringMatching(/^\d{4}-\d{2}$/) } })
  })

  it('si no carga el consumo, lo dice', async () => {
    get.mockImplementation(url => {
      if (url === '/whatsapp/bot/models') return Promise.resolve({ data: MODELS })
      if (url === '/whatsapp/bot/usage') return Promise.reject({ response: { data: { error: 'Mes inválido (YYYY-MM)' } } })
      return Promise.resolve({ data: [] })
    })
    openModelTab()
    expect(await screen.findByText('Mes inválido (YYYY-MM)')).toBeInTheDocument()
  })

  it('elegir otro modelo avisa que falta guardar y Guardar lo manda', async () => {
    openModelTab()
    fireEvent.click(await screen.findByRole('button', { name: /Claude Haiku 5\.5/ }))
    expect(screen.getByText(/Sin guardar/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(put).toHaveBeenCalled())
    expect(put.mock.calls[0][1].model).toBe('haiku-5-5')
  })
})

describe('playground', () => {
  it('prueba con el modelo elegido y muestra lo que costó cada respuesta', async () => {
    post.mockResolvedValue({ data: { replyText: 'Abrimos de 9 a 18', escalate: false, usage: { calls: 1, inputTokens: 1000, outputTokens: 100, cacheReadTokens: 5000, costUsd: 0.0002 } } })
    openModelTab()
    fireEvent.click(await screen.findByRole('button', { name: /Claude Sonnet 5\.6/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Probar' }))
    fireEvent.change(screen.getByPlaceholderText('Escribí un mensaje de prueba…'), { target: { value: '¿A qué hora abren?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))

    expect(await screen.findByText('Abrimos de 9 a 18')).toBeInTheDocument()
    expect(post.mock.calls[0][1].config.model).toBe('sonnet-5-6')
    expect(screen.getByText('1.000 entrada · 5.000 caché · 100 salida · USD 0,0002')).toBeInTheDocument()
  })
})
