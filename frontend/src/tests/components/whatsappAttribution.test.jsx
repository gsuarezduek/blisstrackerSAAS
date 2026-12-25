/**
 * Atribución del origen de las conversaciones de WhatsApp: el detalle que se ve
 * en la conversación y en el lead, y la corrección manual desde el chat.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../../api/client', () => ({ default: { patch: vi.fn() } }))
import api from '../../api/client'
import AttributionDetail, { attributionRows } from '../../components/ventas/AttributionDetail'
import WhatsappAttributionBadge from '../../components/ventas/WhatsappAttributionBadge'
import { LEAD_ORIGINS } from '../../components/ventas/salesCatalog'

beforeEach(() => vi.clearAllMocks())

describe('attributionRows', () => {
  test('clic del link de seguimiento: campaña, fuente/medio, página e ids de clic', () => {
    const rows = attributionRows({
      kind: 'click', code: 'AB3CD', utmSource: 'google', utmMedium: 'cpc', utmCampaign: 'verano',
      gclid: 'G1', landingPage: 'https://www.cliente.com/servicios?x=1', referrer: 'https://www.google.com/',
    })
    const byLabel = Object.fromEntries(rows.map(([l, v]) => [l, v]))
    expect(byLabel['Campaña']).toBe('verano')
    expect(byLabel['Fuente / medio']).toBe('google / cpc')
    expect(byLabel['Página']).toBe('cliente.com/servicios')
    expect(byLabel['Venía de']).toBe('google.com')
    expect(byLabel['ID de clic']).toBe('gclid')
    expect(byLabel['Clic']).toContain('ref AB3CD')
  })

  test('anuncio de Meta: título del anuncio e id', () => {
    const rows = attributionRows({ kind: 'meta_referral', sourceType: 'ad', sourceId: '1202', headline: 'Promo verano' })
    const byLabel = Object.fromEntries(rows.map(([l, v]) => [l, v]))
    expect(byLabel['Vía']).toMatch(/Anuncio de Meta/)
    expect(byLabel['Anuncio']).toBe('Promo verano')
    expect(byLabel['ID del anuncio']).toBe('1202')
  })

  test('lead del formulario web: campaña, página y fecha del envío (sin "Clic")', () => {
    const rows = attributionRows({ kind: 'form', submittedAt: '2026-12-25T15:00:00Z', utmCampaign: 'verano', gclid: 'G-1', landingPage: 'https://blissmkt.ar/servicios' })
    const byLabel = Object.fromEntries(rows.map(([l, v]) => [l, v]))
    expect(byLabel['Campaña']).toBe('verano')
    expect(byLabel['Página']).toBe('blissmkt.ar/servicios')
    expect(byLabel['ID de clic']).toBe('gclid')
    expect(byLabel['Formulario']).toBeTruthy()
    expect(byLabel['Clic']).toBeUndefined()
  })

  test('sin detalle no muestra nada', () => {
    expect(attributionRows(null)).toEqual([])
    const { container } = render(<AttributionDetail detail={null} />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('catálogo de orígenes', () => {
  test('incluye los que asigna la atribución automática', () => {
    const keys = LEAD_ORIGINS.map(o => o.key)
    for (const k of ['google_ads', 'meta_ads', 'organico', 'redes_sociales', 'email', 'directo_desconocido', 'sitio_web']) {
      expect(keys).toContain(k)
    }
  })
})

describe('WhatsappAttributionBadge', () => {
  const conversation = {
    id: 5,
    attribution: { origin: 'google_ads', source: 'click', manual: false, detail: { kind: 'click', utmCampaign: 'verano' } },
  }

  test('muestra el origen y abre el detalle', () => {
    render(<WhatsappAttributionBadge conversation={conversation} />)
    fireEvent.click(screen.getByRole('button', { name: /Origen: Google Ads/ }))
    expect(screen.getByText('verano')).toBeInTheDocument()
    expect(screen.getByText(/link de seguimiento/)).toBeInTheDocument()
  })

  test('sin atribución dice "Sin origen"', () => {
    render(<WhatsappAttributionBadge conversation={{ id: 6, attribution: null }} />)
    expect(screen.getByRole('button', { name: /Origen: Sin origen/ })).toBeInTheDocument()
  })

  test('corregir a mano llama al endpoint y avisa el cambio', async () => {
    const onChanged = vi.fn()
    api.patch.mockResolvedValue({ data: { id: 5, attribution: { origin: 'organico', manual: true } } })
    render(<WhatsappAttributionBadge conversation={conversation} onChanged={onChanged} />)
    fireEvent.click(screen.getByRole('button', { name: /Origen:/ }))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'organico' } })
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith({ origin: 'organico', manual: true }))
    expect(api.patch).toHaveBeenCalledWith('/whatsapp/conversations/5/attribution', { origin: 'organico' })
  })
})
