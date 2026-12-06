import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

// Preferencias → Agentes IA con carpetas: secciones plegables, fila compacta que se
// despliega, "Mover a…" (el camino que funciona en el celular), y el campo único de
// carpeta que sugiere proyectos para vincular.
vi.mock('../../api/client', () => ({
  default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 7, isAdmin: false } }) }))
vi.mock('../../hooks/useMembers', () => ({ default: () => ({ members: [], byId: new Map() }) }))
vi.mock('../../hooks/useRoles', () => ({ default: () => ({ labelFor: r => r, roles: [] }) }))

import api from '../../api/client'
import AgentsTab from '../../pages/preferences/agents'

const folders = [
  { id: 1, name: 'Contenido', projectId: null, project: null, archivedAt: null, agentCount: 1, viaFolderCount: 0 },
  { id: 2, name: 'Cliente X', projectId: 3, project: { id: 3, name: 'Cliente X', active: true }, archivedAt: null, agentCount: 1, viaFolderCount: 1 },
]
const tokens = [
  { id: 10, label: 'Redactor', description: 'Escribe notas', folderId: 1, lastUsedAt: '2026-12-01', workReminderMins: 30, authFailures: [] },
  { id: 11, label: 'Reportes', folderId: 2, lastUsedAt: '2026-12-01', webhookUrl: 'https://h.example.com', authFailures: [] },
  { id: 12, label: 'Suelto', folderId: null, lastUsedAt: null, authFailures: [] },
  { id: 13, label: 'Viejo', folderId: null, lastUsedAt: '2026-01-10', authFailures: [] },
]
const projects = [
  { id: 3, name: 'Cliente X', active: true, members: [{ user: { id: 7 } }] },
  { id: 4, name: 'Cliente Y', active: true, members: [{ user: { id: 7 } }] },
]

// Roster: un agente compartido por otra persona en Cliente X (donde estoy) y otro en un
// proyecto donde no estoy.
const roster = [
  { id: 30, label: 'Auditor', shareable: true, shareUrl: 'https://grok.com/share/a', isMine: false, owner: { id: 8, name: 'Ana' }, projects: [{ id: 3, name: 'Cliente X' }] },
  { id: 31, label: 'Ajeno', shareable: true, shareUrl: 'https://grok.com/share/b', isMine: false, owner: { id: 9, name: 'Beto' }, projects: [{ id: 99, name: 'Otro' }] },
]

function mockGets() {
  api.get.mockImplementation(url => Promise.resolve({
    data: url === '/mcp-tokens' ? tokens
      : url === '/agent-folders' ? folders
      : url === '/projects' ? projects
      : url === '/agents' ? roster
      : url === '/mcp-tokens/wake-config' ? { configured: false, canEdit: false, providers: [] }
      : [],
  }))
}

function renderPage() {
  return render(<MemoryRouter><AgentsTab /></MemoryRouter>)
}

// happy-dom no da un localStorage con la API completa (mismo recurso que projectContext.test.jsx).
const store = new Map()
vi.stubGlobal('localStorage', {
  getItem: k => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: k => store.delete(k),
})

beforeEach(() => {
  vi.clearAllMocks()
  store.clear()
  mockGets()
  api.patch.mockResolvedValue({ data: {} })
  api.post.mockResolvedValue({ data: {} })
  api.delete.mockResolvedValue({ data: { ok: true } })
})

describe('Preferencias → Agentes IA con carpetas', () => {
  it('agrupa por carpeta con "Sin carpeta" al final y la vinculada lleva al proyecto', async () => {
    renderPage()
    await screen.findByText('Redactor')
    const headers = screen.getAllByRole('button', { expanded: true }).map(b => b.textContent)
    expect(headers.filter(t => /Contenido|Cliente X|Sin carpeta/.test(t))).toEqual(['Contenido1', 'Cliente X1', 'Sin carpeta2'])
    expect(screen.getByRole('link', { name: 'Proyecto' })).toHaveAttribute('href', '/proyectos/3')
  })

  it('plegar una carpeta esconde sus agentes y se recuerda', async () => {
    renderPage()
    await screen.findByText('Redactor')
    fireEvent.click(screen.getByRole('button', { name: /Contenido/ }))
    expect(screen.queryByText('Redactor')).toBeNull()
    expect(JSON.parse(localStorage.getItem('agentFolders:collapsed'))).toEqual(['f1'])
  })

  it('la fila se despliega al hacer clic y muestra su configuración', async () => {
    renderPage()
    await screen.findByText('Redactor')
    expect(screen.queryByText(/Recordarle registrar/)).toBeNull()
    fireEvent.click(screen.getByTestId('agent-row-10').querySelector('[role="button"]'))
    expect(screen.getByText(/Recordarle registrar/)).toBeInTheDocument()
  })

  it('"Mover a…" desde el menú mueve el agente a otra carpeta', async () => {
    renderPage()
    await screen.findByText('Suelto')
    const row = screen.getByTestId('agent-row-12')
    fireEvent.click(within(row).getByRole('button', { name: 'Más acciones' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mover a…' }))
    // Abrir el menú no despliega la fila.
    expect(screen.queryByText(/Recordarle registrar/)).toBeNull()
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: /Cliente X/ }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/mcp-tokens/12', { folderId: 2 }))
  })

  it('nueva carpeta: sugiere proyectos donde estoy (sin los ya vinculados) o crea una con el nombre', async () => {
    renderPage()
    await screen.findByText('Redactor')
    fireEvent.click(screen.getByRole('button', { name: '+ Nueva carpeta' }))
    const input = screen.getByPlaceholderText(/Nombre de la carpeta o un proyecto/)
    fireEvent.change(input, { target: { value: 'cliente' } })
    // Cliente X ya tiene carpeta vinculada: solo se ofrece Cliente Y.
    const suggestion = await screen.findByRole('button', { name: /Cliente Y/ })
    expect(screen.queryByRole('button', { name: /Cliente Xvincular/ })).toBeNull()
    fireEvent.click(suggestion)
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/agent-folders', { projectId: 4 }))

    fireEvent.click(screen.getByRole('button', { name: '+ Nueva carpeta' }))
    fireEvent.change(screen.getByPlaceholderText(/Nombre de la carpeta o un proyecto/), { target: { value: 'Pruebas' } })
    fireEvent.click(screen.getByRole('button', { name: 'Crear carpeta «Pruebas»' }))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/agent-folders', { name: 'Pruebas' }))
  })

  it('eliminar una carpeta vinculada avisa cuántos agentes dejan el equipo', async () => {
    const confirmSpy = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmSpy)
    renderPage()
    await screen.findByText('Reportes')
    const header = screen.getByRole('button', { name: /Cliente X/ }).parentElement
    fireEvent.click(within(header).getByRole('button', { name: 'Más acciones' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Eliminar' }))
    expect(confirmSpy.mock.calls[0][0]).toMatch(/1 agente deja el equipo de «Cliente X»/)
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/agent-folders/2'))
  })

  it('el token nuevo nace en la carpeta elegida', async () => {
    api.post.mockResolvedValue({ data: { token: 'bt_x', label: 'Nuevo' } })
    renderPage()
    await screen.findByText('Redactor')
    fireEvent.click(screen.getByRole('button', { name: '+ Generar token' }))
    fireEvent.change(screen.getByPlaceholderText(/Nombre del agente/), { target: { value: 'Nuevo' } })
    fireEvent.change(screen.getByLabelText('Carpeta'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Generar' }))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/mcp-tokens', { label: 'Nuevo', folderId: 1 }))
  })

  it('la búsqueda filtra por nombre y descripción', async () => {
    renderPage()
    await screen.findByText('Redactor')
    fireEvent.change(screen.getByPlaceholderText(/Buscar por nombre/), { target: { value: 'notas' } })
    expect(screen.getByText('Redactor')).toBeInTheDocument()
    expect(screen.queryByText('Suelto')).toBeNull()
    expect(screen.queryByText('Reportes')).toBeNull()
  })

  it('lista los agentes compartidos de mis compañeros de proyecto, con el botón para agregarlos', async () => {
    renderPage()
    expect(await screen.findByText('Auditor')).toBeInTheDocument()
    expect(screen.getByText(/de Ana · Cliente X/)).toBeInTheDocument()
    expect(screen.queryByText('Ajeno')).toBeNull()
    expect(screen.getByRole('link', { name: /Agregar a mi cuenta/ })).toHaveAttribute('href', 'https://grok.com/share/a')
  })

  it('duplicar: copia con nombre y carpeta, y revela el token nuevo', async () => {
    api.post.mockResolvedValue({ data: { id: 20, label: 'Redactor B', token: 'tok_nuevo' } })
    renderPage()
    await screen.findByText('Redactor')
    fireEvent.click(within(screen.getByTestId('agent-row-10')).getByRole('button', { name: 'Más acciones' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicar…' }))
    const dialog = screen.getByRole('dialog')
    // Por default: "(copia)" y la misma carpeta que el original.
    expect(within(dialog).getByLabelText('Nombre')).toHaveValue('Redactor (copia)')
    expect(within(dialog).getByLabelText('Carpeta')).toHaveValue('1')
    fireEvent.change(within(dialog).getByLabelText('Nombre'), { target: { value: 'Redactor B' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Duplicar' }))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/mcp-tokens/10/duplicate', { label: 'Redactor B', folderId: 1 }))
    expect(await screen.findByText('tok_nuevo')).toBeInTheDocument()
  })

  it('dormidos: el filtro deja solo los que no se usan hace más de 30 días', async () => {
    renderPage()
    await screen.findByText('Viejo')
    // "Suelto" nunca se conectó pero no sabemos cuándo se creó: no cuenta.
    const toggle = screen.getByRole('button', { name: /Dormidos · 1/ })
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Viejo')).toBeInTheDocument()
    expect(screen.getByText('Dormido')).toBeInTheDocument()
    expect(screen.queryByText('Redactor')).toBeNull()
  })

  it('seleccionar varios: revocar y mover en bloque solo lo visible', async () => {
    const confirmSpy = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmSpy)
    renderPage()
    await screen.findByText('Redactor')
    fireEvent.click(screen.getByRole('button', { name: 'Seleccionar varios' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar Redactor' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar Suelto' }))
    // Tildar no despliega la fila.
    expect(screen.queryByText(/Recordarle registrar/)).toBeNull()
    expect(screen.getByText('2 seleccionados')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Mover a'), { target: { value: 'none' } })
    fireEvent.click(screen.getByRole('button', { name: 'Mover' }))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/mcp-tokens/bulk-move', { agentIds: [10, 12], folderId: null }))

    fireEvent.click(screen.getByRole('button', { name: 'Seleccionar varios' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar Reportes' }))
    fireEvent.click(screen.getByRole('button', { name: 'Revocar' }))
    expect(confirmSpy.mock.calls.at(-1)[0]).toMatch(/Revocar 1 agente\?/)
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/mcp-tokens/bulk-revoke', { agentIds: [11] }))
  })
})
