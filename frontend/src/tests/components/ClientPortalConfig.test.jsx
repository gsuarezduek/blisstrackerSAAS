import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('../../api/client', () => ({ default: { get: vi.fn(), put: vi.fn(), patch: vi.fn(), post: vi.fn(), delete: vi.fn() } }))
const flags = { contenido: true, whatsapp_proyectos: false }
vi.mock('../../hooks/useFeatureFlag', () => ({ useFeatureFlag: key => ({ enabled: flags[key] ?? false, loading: false }) }))
vi.mock('../../components/HowToButton', () => ({ default: () => null }))
import api from '../../api/client'
import ClientPortalConfig from '../../components/ClientPortalConfig'
import { suggestSlug } from '../../components/clientPortal/portalSections'

const project = { id: 9, name: 'Café Ñandú', marketingEnabled: true, contenidoEnabled: true, briefsEnabled: true, filesEnabled: true, whatsappEnabled: false }
const portal = {
  slug: 'cafe', publicUrl: 'https://bliss.test/report/cafe', active: true, contentEnabled: false,
  showMeetings: false, showMeetingHistory: false, showTeam: true, showObjectives: false, showFiles: true, showBriefs: false,
  whatsappEnabled: false, liveSections: ['analytics'], hasBanner: false,
  contacts: [{ id: 3, email: 'ana@cliente.com', name: 'Ana', active: true, canApprove: true }],
}
const counts = { reports: 6, content: 0, briefs: 1, upcomingMeetings: 0, meetings: 4, team: 3, objectives: 0, files: 12 }

function mockPortal(over = {}, countsOver = {}) {
  api.get.mockResolvedValue({ data: { portal: over === null ? null : { ...portal, ...over }, counts: { ...counts, ...countsOver } } })
}
async function renderConfig(props = {}) {
  const onGoSettings = vi.fn()
  render(<MemoryRouter><ClientPortalConfig project={project} canEdit isAdmin onGoSettings={onGoSettings} {...props} /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Portal del cliente' })
  return { onGoSettings }
}
const row = key => within(screen.getByTestId(`portal-row-${key}`))

describe('ClientPortalConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    flags.contenido = true
    flags.whatsapp_proyectos = false
    mockPortal()
    api.patch.mockResolvedValue({ data: {} })
  })

  it('distingue lo que el cliente ve, lo prendido sin datos y lo oculto', async () => {
    mockPortal({ contentEnabled: true })
    await renderConfig()
    expect(row('team').getByText('Lo ve')).toBeInTheDocument()
    expect(row('content').getByText('Prendido, no aparece')).toBeInTheDocument()
    expect(row('content').getByText(/no hay piezas/)).toBeInTheDocument()
    expect(row('briefs').getByText('Oculto')).toBeInTheDocument()
    expect(row('reports').getByText(/6 publicados/)).toBeInTheDocument()
  })

  it('si no se pudo contar, no afirma que esté vacío', async () => {
    api.get.mockResolvedValue({ data: { portal } })
    await renderConfig()
    expect(row('team').getByText('Lo ve')).toBeInTheDocument()
  })

  it('cada interruptor guarda solo su campo, al tocarlo', async () => {
    await renderConfig()
    const toggle = row('history').getByRole('switch', { name: 'Historial de reuniones' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/projects/9/client-portal', { showMeetingHistory: true }))
  })

  it('dos métricas tocadas seguidas se acumulan', async () => {
    await renderConfig()
    fireEvent.click(row('live').getByRole('button', { name: 'Elegir' }))
    fireEvent.click(screen.getByRole('button', { name: 'Instagram' }))
    fireEvent.click(screen.getByRole('button', { name: 'TikTok' }))
    await waitFor(() => expect(api.patch).toHaveBeenLastCalledWith('/projects/9/client-portal', { liveSections: ['analytics', 'instagram', 'tiktok'] }))
  })

  it('si el guardado falla, lo dice y vuelve a lo guardado', async () => {
    api.patch.mockRejectedValue({ response: { data: { error: 'Sin permiso' } } })
    await renderConfig()
    fireEvent.click(row('briefs').getByRole('switch'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin permiso')
    await waitFor(() => expect(row('briefs').getByRole('switch')).toHaveAttribute('aria-checked', 'false'))
  })

  it('lo apagado en la cuenta se ve bloqueado, con el motivo y el acceso a Ajustes', async () => {
    const { onGoSettings } = await renderConfig({ project: { ...project, contenidoEnabled: false } })
    expect(row('content').getByText('Contenido está apagado en esta cuenta.')).toBeInTheDocument()
    expect(row('content').queryByRole('switch')).not.toBeInTheDocument()
    fireEvent.click(row('content').getByRole('button', { name: 'Prender en Ajustes' }))
    expect(onGoSettings).toHaveBeenCalled()
  })

  it('lo que se prende en Preferencias: link para el admin, aviso para el resto', async () => {
    await renderConfig({ project: { ...project, filesEnabled: false } })
    expect(row('files').getByRole('link', { name: 'Prender en Preferencias' })).toHaveAttribute('href', '/preferences?tab=global')
  })

  it('a quien no es admin no le ofrece Preferencias', async () => {
    await renderConfig({ isAdmin: false, project: { ...project, filesEnabled: false } })
    expect(row('files').queryByRole('link')).not.toBeInTheDocument()
    expect(row('files').getByText('Lo prende un admin')).toBeInTheDocument()
  })

  it('WhatsApp solo se ofrece si el workspace lo tiene, y avisa si nadie tiene permiso', async () => {
    flags.whatsapp_proyectos = true
    mockPortal({ whatsappEnabled: true })
    await renderConfig({ project: { ...project, whatsappEnabled: true } })
    expect(row('whatsapp').getByText(/Ningún contacto tiene permiso/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Bandeja' })).toBeInTheDocument()
  })

  it('avisa si el portal está apagado o si nadie puede entrar', async () => {
    mockPortal({ contacts: [] })
    await renderConfig()
    expect(screen.getByText(/Nadie puede entrar todavía/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('switch', { name: 'Portal activo' }))
    expect(screen.getByText(/El portal está apagado/)).toBeInTheDocument()
  })

  it('avisa cuando hay piezas para mostrar pero ningún contacto puede aprobar', async () => {
    mockPortal({ contentEnabled: true, contacts: [{ ...portal.contacts[0], canApprove: false }] }, { content: 5 })
    await renderConfig()
    expect(row('content').getByText(/Ningún contacto puede aprobar/)).toBeInTheDocument()
  })

  it('sin permiso de edición se ve todo, pero no se toca', async () => {
    await renderConfig({ canEdit: false, isAdmin: false })
    expect(row('team').getByRole('switch')).toBeDisabled()
    expect(screen.queryByText('Eliminar portal')).not.toBeInTheDocument()
  })

  it('sin portal, lo crea con un link sugerido', async () => {
    mockPortal(null)
    api.put.mockResolvedValue({ data: {} })
    await renderConfig()
    expect(screen.getByLabelText('Dirección del link')).toHaveValue('cafe-nandu')
    mockPortal()
    fireEvent.click(screen.getByRole('button', { name: 'Crear portal' }))
    expect(await screen.findByText('Qué ve el cliente')).toBeInTheDocument()
    expect(api.put).toHaveBeenCalledWith('/projects/9/client-portal', { slug: 'cafe-nandu', active: true, showFiles: true, liveSections: [] })
  })

  it('suggestSlug: sin tildes ni guiones sobrantes y con tope de 40', () => {
    expect(suggestSlug('  Estudio Pérez & Cía. ')).toBe('estudio-perez-cia')
    expect(suggestSlug('a'.repeat(60))).toHaveLength(40)
  })
})
