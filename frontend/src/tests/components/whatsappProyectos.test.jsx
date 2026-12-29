// WhatsApp por proyecto (Fase 4 del plan): la página /whatsapp, el ámbito de los
// componentes compartidos con Ventas y el interruptor por proyecto.
//  - El selector solo ofrece proyectos con WhatsApp prendido (true explícito).
//  - Sin ninguno, la pantalla explica que se prende desde la ficha → Ajustes.
//  - "Todos los proyectos" es la bandeja unificada; abrir un chat lleva a su proyecto.
//  - Adentro de un proyecto, los componentes piden por /whatsapp-proyectos/projects/:id.
//  - Ventas sin provider sigue pidiendo por /whatsapp.
//  - El conector de un número de proyecto muestra los requisitos de Meta.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'

const get = vi.fn()
const post = vi.fn()
const put = vi.fn()
vi.mock('../../api/client', () => ({
  default: { get: (...a) => get(...a), post: (...a) => post(...a), put: (...a) => put(...a), patch: vi.fn(), delete: vi.fn() },
}))
const flag = vi.hoisted(() => ({ enabled: true }))
vi.mock('../../hooks/useFeatureFlag', () => ({ useFeatureFlag: () => ({ enabled: flag.enabled, loading: false }) }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 1, isAdmin: false } }) }))
const active = vi.hoisted(() => ({ project: null, set: null }))
vi.mock('../../context/ProjectContext', () => ({
  useActiveProject: () => ({ activeProject: active.project, setActiveProject: active.set, clearActiveProject: vi.fn() }),
}))
vi.mock('../../lib/socket', () => ({ connectSocket: () => null }))
// La barra lateral se dibuja con su propio contexto (tema, workspace, contadores): acá alcanza con saber que está.
vi.mock('../../components/Navbar', () => ({ default: () => <nav data-testid="navbar" /> }))
vi.mock('../../context/WorkspaceContext', () => ({
  useWorkspace: () => ({ workspace: { timezone: 'America/Argentina/Buenos_Aires' } }),
}))

import WhatsappProyectos from '../../pages/WhatsappProyectos'
import WhatsappConnectForm from '../../components/ventas/WhatsappConnectForm'
import { ProjectWhatsappScope, useWhatsappScope } from '../../context/WhatsappScopeContext'
import { PROJECT_SECTIONS, isSectionOn } from '../../components/ProjectModulesToggle'

const PROJECTS = [
  { id: 10, name: 'Cliente A', whatsappEnabled: true },
  { id: 11, name: 'Cliente B', whatsappEnabled: false },
  { id: 12, name: 'Cliente C' },                               // sin el campo: apagado
  { id: 13, name: 'Privado', whatsappEnabled: true, locked: true },
]

function LocationProbe() {
  const loc = useLocation()
  return <span data-testid="location">{loc.search}</span>
}

function renderPage(url = '/whatsapp') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/whatsapp" element={<><WhatsappProyectos /><LocationProbe /></>} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  flag.enabled = true
  active.project = null
  active.set = vi.fn()
  get.mockImplementation((url) => {
    if (url === '/projects') return Promise.resolve({ data: PROJECTS })
    if (url === '/whatsapp-proyectos/conversations') return Promise.resolve({ data: [] })
    if (url.endsWith('/access')) return Promise.resolve({ data: { canConfigure: true } })
    if (url.endsWith('/account')) return Promise.resolve({ data: null })
    if (url.endsWith('/bot')) return Promise.resolve({ data: { enabled: false, model: 'haiku-5-5' } })
    return Promise.resolve({ data: {} })
  })
})

describe('página /whatsapp', () => {
  it('el selector solo ofrece los proyectos con WhatsApp prendido que la persona puede abrir', async () => {
    renderPage()
    const select = await screen.findByLabelText('Proyecto')
    const options = [...select.querySelectorAll('option')].map(o => o.textContent)
    expect(options).toEqual(['Todos los proyectos', 'Cliente A'])
  })

  it('muestra la barra lateral, como el resto de las pantallas (también sin el flag)', async () => {
    renderPage()
    expect(await screen.findByLabelText('Proyecto')).toBeInTheDocument()
    expect(screen.getByTestId('navbar')).toBeInTheDocument()
  })

  it('sin ningún proyecto con WhatsApp explica dónde se prende', async () => {
    get.mockImplementation(url => Promise.resolve({ data: url === '/projects' ? [{ id: 11, name: 'B', whatsappEnabled: false }] : [] }))
    renderPage()
    expect(await screen.findByText('Ningún proyecto tiene WhatsApp prendido')).toBeInTheDocument()
    expect(screen.getByText(/ficha del proyecto → Ajustes/)).toBeInTheDocument()
  })

  it('sin el flag del workspace no pide nada', async () => {
    flag.enabled = false
    renderPage()
    expect(await screen.findByText('WhatsApp no está habilitado')).toBeInTheDocument()
    expect(screen.getByTestId('navbar')).toBeInTheDocument()
    expect(get).not.toHaveBeenCalled()
  })

  it('"Todos los proyectos": la bandeja unificada; abrir un chat lleva a su proyecto', async () => {
    get.mockImplementation((url) => {
      if (url === '/projects') return Promise.resolve({ data: PROJECTS })
      if (url === '/whatsapp-proyectos/conversations') {
        return Promise.resolve({ data: [{ id: 5, phoneE164: '+5491100000000', contactName: 'Ana', project: { id: 10, name: 'Cliente A' }, lastMessage: null }] })
      }
      if (url.endsWith('/access')) return Promise.resolve({ data: { canConfigure: false } })
      return Promise.resolve({ data: null })
    })
    renderPage()
    fireEvent.click(await screen.findByText('Ana'))
    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('projectId=10'))
    expect(screen.getByTestId('location').textContent).toContain('conversation=5')
  })

  it('el proyecto fijado se adopta solo si tiene WhatsApp prendido', async () => {
    active.project = { id: 10, name: 'Cliente A', whatsappEnabled: true }
    renderPage()
    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('projectId=10'))
  })

  it('un proyecto fijado sin WhatsApp no se adopta', async () => {
    active.project = { id: 11, name: 'Cliente B', whatsappEnabled: false }
    renderPage()
    await screen.findByLabelText('Proyecto')
    expect(screen.getByTestId('location').textContent).not.toContain('projectId')
  })

  it('adentro de un proyecto, la bandeja pide por la ruta del proyecto', async () => {
    renderPage('/whatsapp?projectId=10')
    await waitFor(() => expect(get).toHaveBeenCalledWith('/whatsapp-proyectos/projects/10/account'))
    expect(get).not.toHaveBeenCalledWith('/whatsapp/account')
  })

  it('la pestaña Bot muestra la configuración completa en la página, sin modal', async () => {
    renderPage('/whatsapp?projectId=10&tab=bot')
    expect(await screen.findByRole('button', { name: 'Personalidad' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Probar' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Configurar el bot' })).not.toBeInTheDocument()
    // Sin cambios no hay nada que guardar ni descartar.
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Descartar cambios' })).toBeDisabled()
  })

  it('un cambio avisa "sin guardar", Guardar lo manda al bot del proyecto y Descartar lo vuelve atrás', async () => {
    put.mockResolvedValue({ data: { enabled: false, model: 'haiku-5-5', prompt: 'Somos una panadería' } })
    renderPage('/whatsapp?projectId=10&tab=bot')
    const textarea = await screen.findByPlaceholderText(/Sos un asistente comercial/)
    fireEvent.change(textarea, { target: { value: 'Somos una panadería' } })
    expect(screen.getByText('Cambios sin guardar')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(put).toHaveBeenCalledWith('/whatsapp-proyectos/projects/10/bot', expect.objectContaining({ prompt: 'Somos una panadería' })))
    await waitFor(() => expect(screen.queryByText('Cambios sin guardar')).not.toBeInTheDocument())

    fireEvent.change(screen.getByPlaceholderText(/Sos un asistente comercial/), { target: { value: 'Otra cosa' } })
    fireEvent.click(screen.getByRole('button', { name: 'Descartar cambios' }))
    await waitFor(() => expect(screen.getByPlaceholderText(/Sos un asistente comercial/)).toHaveValue('Somos una panadería'))
    expect(screen.queryByText('Cambios sin guardar')).not.toBeInTheDocument()
  })

  it('quien no puede configurar ve solo el resumen', async () => {
    const base = get.getMockImplementation()
    get.mockImplementation(url => url.endsWith('/access') ? Promise.resolve({ data: { canConfigure: false } }) : base(url))
    renderPage('/whatsapp?projectId=10&tab=bot')
    expect(await screen.findByText('Lo configura el equipo del proyecto o un admin.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Personalidad' })).not.toBeInTheDocument()
  })
})

describe('ámbito de los componentes compartidos con Ventas', () => {
  function Probe() {
    const { basePath, isSales } = useWhatsappScope()
    return <span>{`${basePath}|${isSales}`}</span>
  }

  it('sin provider es Ventas', () => {
    render(<Probe />)
    expect(screen.getByText('/whatsapp|true')).toBeInTheDocument()
  })

  it('con ProjectWhatsappScope es el proyecto', () => {
    render(<ProjectWhatsappScope projectId={10} canConfigure><Probe /></ProjectWhatsappScope>)
    expect(screen.getByText('/whatsapp-proyectos/projects/10|false')).toBeInTheDocument()
  })

  it('conectar un número de proyecto muestra los requisitos de Meta y postea a su ruta', async () => {
    post.mockResolvedValue({ data: { id: 1 } })
    const onConnected = vi.fn()
    render(<ProjectWhatsappScope projectId={10} canConfigure><WhatsappConnectForm onClose={vi.fn()} onConnected={onConnected} /></ProjectWhatsappScope>)
    expect(screen.getByText(/portfolio comercial del cliente/)).toBeInTheDocument()
    expect(screen.getByText(/medio de pago cargado en Meta/)).toBeInTheDocument()
    // Con los requisitos es más alto que la pantalla: tope de alto y scroll adentro (antes se cortaba arriba).
    const panel = screen.getByTestId('whatsapp-connect-panel')
    expect(panel.className).toMatch(/max-h-/)
    expect(panel.className).toMatch(/overflow-y-auto/)
  })

  it('en Ventas el conector no muestra los requisitos de un cliente', () => {
    render(<WhatsappConnectForm onClose={vi.fn()} onConnected={vi.fn()} />)
    expect(screen.queryByText(/portfolio comercial del cliente/)).not.toBeInTheDocument()
  })
})

describe('interruptor por proyecto', () => {
  const whatsapp = PROJECT_SECTIONS.find(s => s.field === 'whatsappEnabled')

  it('WhatsApp arranca apagado si el campo no vino; el resto, prendido', () => {
    expect(isSectionOn({}, whatsapp)).toBe(false)
    expect(isSectionOn({ whatsappEnabled: true }, whatsapp)).toBe(true)
    expect(isSectionOn({}, PROJECT_SECTIONS.find(s => s.field === 'marketingEnabled'))).toBe(true)
  })

  it('no se ofrece al crear el proyecto', () => {
    expect(whatsapp.settingsOnly).toBe(true)
    expect(whatsapp.onCreate).toBe(false)
  })
})
