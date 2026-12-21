// Indicador del autoguardado en la ficha de la pieza (auditoría 6.5).
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SaveIndicator } from '../../components/contenido/ContentPieceModal'

const s = (state, retry = vi.fn()) => ({ state, retry })
const show = saves => render(<MemoryRouter><SaveIndicator saves={saves} /></MemoryRouter>)

describe('SaveIndicator', () => {
  it('nada hasta que se edita algo', () => {
    const { container } = show([s('idle'), s('idle')])
    expect(container).toBeEmptyDOMElement()
  })
  it('Guardando mientras alguno guarda; Guardado cuando terminaron', () => {
    show([s('saving'), s('saved')])
    expect(screen.getByText('Guardando…')).toBeInTheDocument()
  })
  it('Guardado', () => {
    show([s('saved'), s('idle')])
    expect(screen.getByText('Guardado')).toBeInTheDocument()
  })
  it('un error manda: "No se guardó · Reintentar" reintenta solo los que fallaron', () => {
    const ok = s('saved'); const bad1 = s('error'); const bad2 = s('error')
    show([ok, bad1, s('saving'), bad2])
    fireEvent.click(screen.getByText('Reintentar'))
    expect(bad1.retry).toHaveBeenCalled()
    expect(bad2.retry).toHaveBeenCalled()
    expect(ok.retry).not.toHaveBeenCalled()
  })
})
