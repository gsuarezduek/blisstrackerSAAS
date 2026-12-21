// Autoguardado sin pérdida (auditoría 6.5): guardar lo pendiente al cerrar,
// no pisar el borrador si el PATCH falla, reintentar y avisar al cerrar la pestaña.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { useState } from 'react'
import useDebouncedCommit from '../../hooks/useDebouncedCommit'

function Field({ value, onCommit }) {
  const [draft, setDraft, status] = useDebouncedCommit(value, onCommit, 600)
  return (
    <>
      <input aria-label="campo" value={draft} onChange={e => setDraft(e.target.value)} />
      <span data-testid="estado">{status.state}</span>
      <button onClick={status.retry}>reintentar</button>
    </>
  )
}

// Imita useContentPieces: optimismo y, si falla, vuelve al valor anterior.
function Harness({ save, show = true }) {
  const [value, setValue] = useState('viejo')
  const onCommit = async v => {
    const before = value
    setValue(v)
    try { await save(v) } catch (e) { setValue(before); throw e }
  }
  return show ? <Field value={value} onCommit={onCommit} /> : null
}

const type = text => fireEvent.change(screen.getByLabelText('campo'), { target: { value: text } })
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('useDebouncedCommit', () => {
  it('guarda al dejar de escribir y pasa por Guardando → Guardado', async () => {
    let resolve
    const save = vi.fn(() => new Promise(r => { resolve = r }))
    render(<Harness save={save} />)
    type('nuevo')
    expect(save).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(600) })
    expect(save).toHaveBeenCalledWith('nuevo')
    expect(screen.getByTestId('estado')).toHaveTextContent('saving')
    await act(async () => { resolve() }); await flush()
    expect(screen.getByTestId('estado')).toHaveTextContent('saved')
  })

  it('si el guardado falla, el texto queda en el campo y "reintentar" lo vuelve a mandar', async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error('500')).mockResolvedValueOnce()
    render(<Harness save={save} />)
    type('texto largo que no quiero perder')
    await act(async () => { vi.advanceTimersByTime(600) }); await flush()
    expect(screen.getByTestId('estado')).toHaveTextContent('error')
    expect(screen.getByLabelText('campo')).toHaveValue('texto largo que no quiero perder')
    fireEvent.click(screen.getByText('reintentar')); await flush()
    expect(save).toHaveBeenLastCalledWith('texto largo que no quiero perder')
    expect(screen.getByTestId('estado')).toHaveTextContent('saved')
  })

  it('cerrar antes del debounce manda lo pendiente en vez de descartarlo', async () => {
    const save = vi.fn().mockResolvedValue()
    const { rerender } = render(<Harness save={save} />)
    type('a medio escribir')
    rerender(<Harness save={save} show={false} />)
    await flush()
    expect(save).toHaveBeenCalledWith('a medio escribir')
  })

  it('cerrar mientras guarda no lo manda dos veces', async () => {
    const save = vi.fn(() => new Promise(() => {}))
    const { rerender } = render(<Harness save={save} />)
    type('x')
    await act(async () => { vi.advanceTimersByTime(600) })
    rerender(<Harness save={save} show={false} />)
    await flush()
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('lo que cambia afuera entra al campo si no hay cambios propios', () => {
    const { rerender } = render(<Field value="a" onCommit={vi.fn()} />)
    rerender(<Field value="b" onCommit={vi.fn()} />)
    expect(screen.getByLabelText('campo')).toHaveValue('b')
  })

  it('con cambios sin guardar, cerrar la pestaña pide confirmación', async () => {
    render(<Harness save={() => new Promise(() => {})} />)
    const clean = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(clean)
    expect(clean.defaultPrevented).toBe(false)
    type('sin guardar')
    const dirty = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(dirty)
    expect(dirty.defaultPrevented).toBe(true)
  })
})
