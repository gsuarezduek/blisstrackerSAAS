import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import WhatsappMessageInput from '../../components/ventas/WhatsappMessageInput'

// En tablets/celulares un input de archivo sin `accept` solo ofrece Fotos/Cámara;
// el clip tiene que pedir documentos explícitamente y fotos/video van aparte.
function mockTouch(isTouch) {
  window.matchMedia = vi.fn().mockImplementation(query => ({
    matches: isTouch && query.includes('coarse'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

describe('WhatsappMessageInput — adjuntos según el tipo de pantalla', () => {
  const original = window.matchMedia
  afterEach(() => { window.matchMedia = original })

  it('en la compu: un solo clip que acepta cualquier archivo', () => {
    mockTouch(false)
    render(<WhatsappMessageInput onSend={vi.fn()} onSendMedia={vi.fn()} />)
    expect(screen.getByTestId('wa-file-input')).not.toHaveAttribute('accept')
    expect(screen.queryByTestId('wa-media-input')).toBeNull()
    expect(screen.getByLabelText('Adjuntar archivo')).toBeInTheDocument()
  })

  it('en pantalla táctil: clip para documentos + botón aparte para fotos/video', () => {
    mockTouch(true)
    render(<WhatsappMessageInput onSend={vi.fn()} onSendMedia={vi.fn()} />)
    const docAccept = screen.getByTestId('wa-file-input').getAttribute('accept')
    expect(docAccept).toContain('application/*')
    expect(docAccept).toContain('.pdf')
    expect(docAccept).not.toContain('image/')
    expect(screen.getByTestId('wa-media-input')).toHaveAttribute('accept', 'image/*,video/*')
    expect(screen.getByLabelText('Adjuntar documento')).toBeInTheDocument()
    expect(screen.getByLabelText('Foto o video')).toBeInTheDocument()
  })
})
