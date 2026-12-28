import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import axios from 'axios'
import api from '../../api/client'
import ProposalsPanel from '../../components/ventas/ProposalsPanel'
import ProposalPublic from '../../pages/ProposalPublic'

vi.mock('../../api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } }))
vi.mock('axios', () => ({ default: { get: vi.fn() } }))
vi.mock('../../components/ventas/ProposalModal', () => ({ default: () => <div>editor original</div> }))

const base = {
  id: 5, version: 1, title: 'Propuesta Acme', status: 'draft', createdAt: '2026-12-01T12:00:00Z', publicToken: 'abc', doc: { blocks: [] }, pdfName: null,
  plans: [{ label: 'Completo', price: 900, currency: 'USD', plusIva: true, services: [{ name: 'SEO', description: null }] }],
}
const pdf = new File(['%PDF-1.7'], 'Final.pdf', { type: 'application/pdf' })

function renderPanel(proposals) {
  api.get.mockImplementation(url => Promise.resolve({ data: url === '/services' ? [{ id: 1, name: 'SEO' }, { id: 2, name: 'Redes' }] : proposals }))
  render(<ProposalsPanel leadId={1} currency="ARS" />)
}

beforeEach(() => { vi.clearAllMocks(); window.scrollTo = vi.fn() })

describe('PDF final desde el lead', () => {
  it('sube el PDF junto con los precios y servicios corregidos', async () => {
    api.put.mockResolvedValue({ data: {} })
    renderPanel([base])
    fireEvent.click(await screen.findByText('Subir PDF final'))
    fireEvent.change(screen.getByLabelText('PDF de la propuesta'), { target: { files: [pdf] } })
    fireEvent.change(screen.getByLabelText('Precio por mes'), { target: { value: '750' } })
    fireEvent.click(await screen.findByRole('button', { name: 'Redes' }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Subir PDF' }).at(-1))

    await waitFor(() => expect(api.put).toHaveBeenCalled())
    const [url, form] = api.put.mock.calls[0]
    expect(url).toBe('/ventas/leads/1/proposals/5/pdf')
    expect(form.get('file').name).toBe('Final.pdf')
    const [plan] = JSON.parse(form.get('plans'))
    expect(plan.price).toBe(750)
    expect(plan.services.map(s => s.name)).toEqual(['SEO', 'Redes'])
  })

  it('no deja elegir algo que no sea PDF ni subir sin archivo', async () => {
    renderPanel([])
    fireEvent.click(await screen.findByText('Subir PDF'))
    const submit = () => fireEvent.click(screen.getAllByRole('button', { name: 'Subir PDF' }).at(-1))
    submit()
    expect(screen.getByRole('alert').textContent).toMatch(/Elegí el PDF/)
    fireEvent.change(screen.getByLabelText('PDF de la propuesta'), { target: { files: [new File(['x'], 'a.docx')] } })
    expect(screen.getByRole('alert').textContent).toMatch(/tiene que ser un PDF/)
    expect(api.post).not.toHaveBeenCalled()
  })

  it('con PDF cargado, Ver/Editar abre el PDF y desde ahí se llega a la original', async () => {
    renderPanel([{ ...base, status: 'confirmed', pdfName: 'Final.pdf' }])
    expect(await screen.findByText('PDF final')).toBeTruthy()
    fireEvent.click(screen.getByText('Ver/Editar'))
    expect(screen.getByText('Actual: Final.pdf')).toBeTruthy()
    fireEvent.click(screen.getByText('Ver versión original'))
    expect(screen.getByText('editor original')).toBeTruthy()
  })

  it('si la propuesta es solo el PDF, no ofrece quitarlo ni ver la original', async () => {
    renderPanel([{ ...base, doc: null, status: 'confirmed', pdfName: 'Final.pdf' }])
    fireEvent.click(await screen.findByText('Ver/Editar'))
    expect(screen.queryByText('Quitar PDF')).toBeNull()
    expect(screen.queryByText('Ver versión original')).toBeNull()
  })
})

it('el link público muestra el PDF final', async () => {
  axios.get.mockImplementation(url => Promise.resolve({
    data: url.includes('/pdf') ? { url: 'https://r2.test/firmada' } : { title: 'Propuesta Acme', version: 1, createdAt: '2026-12-01T12:00:00Z', pdf: { name: 'Final.pdf', size: 10 }, workspace: { name: 'Bliss' } },
  }))
  render(<MemoryRouter initialEntries={['/proposal/abc']}><Routes><Route path="/proposal/:token" element={<ProposalPublic />} /></Routes></MemoryRouter>)
  expect((await screen.findByTitle('Final.pdf')).getAttribute('src')).toBe('https://r2.test/firmada')
  expect(screen.getByText('Ver PDF')).toBeTruthy()
})
