import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, fireEvent, screen } from '@testing-library/react'
import { installBackdropClickGuard } from '../../lib/backdropClickGuard'

// El modal típico de la app: fondo `fixed inset-0` con onClick que cierra, panel hijo.
function Modal({ onClose, onInnerClick, backdropClass = 'fixed inset-0 bg-black/40' }) {
  return (
    <div data-testid="backdrop" className={backdropClass} onClick={onClose}>
      <div data-testid="panel" onClick={e => e.stopPropagation()}>
        <p data-testid="text">Texto para seleccionar</p>
        <button onClick={onInnerClick}>Guardar</button>
      </div>
    </div>
  )
}

// Un gesto completo: mousedown en un elemento, mouseup en otro, y el click que el
// navegador manda al ancestro común de los dos.
function gesture(down, up, clickTarget) {
  fireEvent.mouseDown(down)
  fireEvent.mouseUp(up)
  fireEvent.click(clickTarget)
}

describe('guard de clic en el fondo de los modales', () => {
  let uninstall
  beforeEach(() => { uninstall = installBackdropClickGuard(document) })
  afterEach(() => { uninstall() })

  it('seleccionar texto adentro y soltar sobre el fondo NO cierra', () => {
    const onClose = vi.fn()
    render(<Modal onClose={onClose} />)
    const backdrop = screen.getByTestId('backdrop')
    gesture(screen.getByTestId('text'), backdrop, backdrop)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('empezar en el fondo y soltar adentro del panel NO cierra', () => {
    const onClose = vi.fn()
    render(<Modal onClose={onClose} />)
    const backdrop = screen.getByTestId('backdrop')
    gesture(backdrop, screen.getByTestId('text'), backdrop)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('un clic normal en el fondo sigue cerrando', () => {
    const onClose = vi.fn()
    render(<Modal onClose={onClose} />)
    const backdrop = screen.getByTestId('backdrop')
    gesture(backdrop, backdrop, backdrop)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('no toca los clics dentro del panel', () => {
    const onInnerClick = vi.fn()
    render(<Modal onClose={() => {}} onInnerClick={onInnerClick} />)
    const btn = screen.getByRole('button', { name: 'Guardar' })
    gesture(btn, btn, btn)
    expect(onInnerClick).toHaveBeenCalledTimes(1)
  })

  it('un clic sin mousedown/mouseup registrados (sintético) pasa', () => {
    const onClose = vi.fn()
    render(<Modal onClose={onClose} />)
    fireEvent.click(screen.getByTestId('backdrop'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('no afecta a elementos que no son fondo', () => {
    const onClick = vi.fn()
    render(<div data-testid="row" className="flex" onClick={onClick}><span data-testid="a">a</span><span data-testid="b">b</span></div>)
    gesture(screen.getByTestId('a'), screen.getByTestId('b'), screen.getByTestId('row'))
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('reconoce un fondo marcado con data-modal-backdrop', () => {
    const onClose = vi.fn()
    render(
      <div data-testid="backdrop" data-modal-backdrop className="absolute top-0 left-0 w-full h-full" onClick={onClose}>
        <p data-testid="text">x</p>
      </div>
    )
    const backdrop = screen.getByTestId('backdrop')
    gesture(screen.getByTestId('text'), backdrop, backdrop)
    expect(onClose).not.toHaveBeenCalled()
  })
})
