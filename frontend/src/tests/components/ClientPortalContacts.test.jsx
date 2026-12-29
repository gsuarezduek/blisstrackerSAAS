import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

vi.mock('../../api/client', () => ({ default: { patch: vi.fn(), post: vi.fn(), delete: vi.fn() } }))
import api from '../../api/client'
import ClientPortalContacts from '../../components/ClientPortalContacts'

const contacts = [{ id: 3, email: 'ana@cliente.com', name: 'Ana', active: true, whatsappInbox: true, whatsappBot: false }]

describe('ClientPortalContacts — permisos de WhatsApp', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('sin WhatsApp en el portal no muestra los permisos', () => {
    render(<ClientPortalContacts projectId={9} contacts={contacts} canEdit onChanged={() => {}} />)
    expect(screen.queryByRole('button', { name: 'Bandeja' })).not.toBeInTheDocument()
  })

  it('muestra el estado de cada permiso y lo invierte al tocarlo', async () => {
    api.patch.mockResolvedValue({ data: {} })
    const onChanged = vi.fn()
    render(<ClientPortalContacts projectId={9} contacts={contacts} canEdit onChanged={onChanged} whatsapp />)
    expect(screen.getByRole('button', { name: 'Bandeja' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Bot' })).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(screen.getByRole('button', { name: 'Bot' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/projects/9/client-portal/contacts/3', { whatsappBot: true }))
    expect(onChanged).toHaveBeenCalled()
  })

  it('si el cambio falla, lo dice', async () => {
    api.patch.mockRejectedValue({ response: { data: { error: 'Sin permiso' } } })
    render(<ClientPortalContacts projectId={9} contacts={contacts} canEdit onChanged={() => {}} whatsapp />)
    fireEvent.click(screen.getByRole('button', { name: 'Bandeja' }))
    expect(await screen.findByText('Sin permiso')).toBeInTheDocument()
  })

  it('sin permiso de edición los permisos se ven pero no se tocan', () => {
    render(<ClientPortalContacts projectId={9} contacts={contacts} canEdit={false} onChanged={() => {}} whatsapp />)
    expect(screen.getByRole('button', { name: 'Bandeja' })).toBeDisabled()
  })
})

describe('ClientPortalContacts — permiso de aprobación', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('aparece solo si el portal muestra Contenido, y se puede quitar', async () => {
    api.patch.mockResolvedValue({ data: {} })
    const people = [{ ...contacts[0], canApprove: true }]
    const { rerender } = render(<ClientPortalContacts projectId={9} contacts={people} canEdit onChanged={() => {}} />)
    expect(screen.queryByRole('button', { name: 'Aprueba contenido' })).not.toBeInTheDocument()

    rerender(<ClientPortalContacts projectId={9} contacts={people} canEdit onChanged={() => {}} approval />)
    const pill = screen.getByRole('button', { name: 'Aprueba contenido' })
    expect(pill).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(pill)
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/projects/9/client-portal/contacts/3', { canApprove: false }))
  })

  it('si no se puede desactivar un contacto, lo dice', async () => {
    api.patch.mockRejectedValue({})
    render(<ClientPortalContacts projectId={9} contacts={contacts} canEdit onChanged={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Desactivar' }))
    expect(await screen.findByText('No se pudo cambiar el contacto')).toBeInTheDocument()
  })
})
