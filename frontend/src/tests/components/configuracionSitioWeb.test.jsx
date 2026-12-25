/**
 * Configuración de Ventas → Sitio web: el script del sitio, el formulario de
 * contacto (con sus campos ocultos) y los botones de WhatsApp en un solo lugar.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('../../api/client', () => ({ default: { get: vi.fn(), patch: vi.fn(), post: vi.fn(), delete: vi.fn() } }))
vi.mock('../../components/ventas/ConfiguracionGeneral', () => ({ default: () => <div>general</div> }))
import api from '../../api/client'
import ConfiguracionTab from '../../components/ventas/ConfiguracionTab'

const SNIPPET = 'https://api.test/api/public/wa/bliss/snippet.js'
const CLICK_TO_CHAT = {
  url: 'https://api.test/api/public/wa/bliss', snippetUrl: SNIPPET, phone: '5492615551234',
  customPhone: null, customMessage: null, defaultMessage: 'Hola!', clicks30d: 3, conversations30d: 1,
}

function mockApi({ account = { id: 1, clickToChat: CLICK_TO_CHAT }, accountError = false } = {}) {
  api.get.mockImplementation((url) => {
    if (url === '/ventas/lead-webhook') return Promise.resolve({ data: { token: 't', url: 'https://api.test/api/public/leads/t', snippetUrl: SNIPPET } })
    if (url === '/whatsapp/account') return accountError ? Promise.reject(new Error('403')) : Promise.resolve({ data: account })
    return Promise.reject(new Error(`no mock: ${url}`))
  })
}

function renderAt(section) {
  return render(
    <MemoryRouter initialEntries={[`/admin/ventas?tab=configuracion&section=${section}`]}>
      <ConfiguracionTab />
    </MemoryRouter>,
  )
}

beforeEach(() => vi.clearAllMocks())

describe('Configuración → Sitio web', () => {
  test('muestra el script, el formulario con campos ocultos y los botones de WhatsApp', async () => {
    mockApi()
    renderAt('sitio-web')
    expect(await screen.findByText(`<script src="${SNIPPET}" async></script>`)).toBeInTheDocument()
    expect(screen.getByDisplayValue('https://api.test/api/public/leads/t')).toBeInTheDocument()
    expect(screen.getByText(/\[hidden utm_source\]/)).toBeInTheDocument()
    expect(await screen.findByText(/3 clics · 1 conversación atribuida/)).toBeInTheDocument()
    // El link de seguimiento ya no pide el script aparte.
    expect(screen.getAllByText(/snippet\.js/)).toHaveLength(1)
  })

  test('el link viejo ?section=formulario abre Sitio web', async () => {
    mockApi()
    renderAt('formulario')
    expect(await screen.findByText('Script de seguimiento')).toBeInTheDocument()
  })

  test('sin WhatsApp conectado lo dice y el script sigue disponible para el formulario', async () => {
    mockApi({ account: null })
    renderAt('sitio-web')
    expect(await screen.findByText(/Todavía no hay un WhatsApp conectado/)).toBeInTheDocument()
    expect(screen.getByText('Script de seguimiento')).toBeInTheDocument()
  })

  test('sin el módulo WhatsApp habilitado no rompe la sección', async () => {
    mockApi({ accountError: true })
    renderAt('sitio-web')
    expect(await screen.findByText(/no está habilitado/)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByDisplayValue('https://api.test/api/public/leads/t')).toBeInTheDocument())
  })
})
