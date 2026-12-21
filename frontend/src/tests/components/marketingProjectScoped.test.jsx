// Respuestas fuera de orden en Marketing (auditoría 6.7): al cambiar de proyecto
// la pestaña se remonta, así que la respuesta tardía del proyecto anterior no
// pisa la del nuevo. Ver components/marketing/ProjectScoped.jsx.
import { describe, it, expect } from 'vitest'
import { useEffect, useState } from 'react'
import { render, screen, act } from '@testing-library/react'
import ProjectScoped from '../../components/marketing/ProjectScoped'

// Una pestaña típica: pide sus datos al montarse y cuando cambia el proyecto.
function makeTab(pending) {
  return function Tab({ projectId }) {
    const [data, setData] = useState(null)
    const [filter, setFilter] = useState('todos')
    useEffect(() => { pending[projectId].then(setData) }, [projectId])
    return (
      <>
        <p>{data ?? 'cargando'}</p>
        <button onClick={() => setFilter('solo-errores')}>{filter}</button>
      </>
    )
  }
}

function deferred() {
  let resolve
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}

describe('ProjectScoped', () => {
  it('la respuesta tardía del proyecto anterior no pinta el nuevo', async () => {
    const a = deferred(); const b = deferred()
    const Tab = makeTab({ 1: a.promise, 2: b.promise })
    const { rerender } = render(<ProjectScoped projectId={1}><Tab projectId={1} /></ProjectScoped>)
    rerender(<ProjectScoped projectId={2}><Tab projectId={2} /></ProjectScoped>)
    await act(async () => { b.resolve('datos de Beta') })
    await act(async () => { a.resolve('datos de Acme') }) // llega tarde
    expect(screen.getByText('datos de Beta')).toBeInTheDocument()
    expect(screen.queryByText('datos de Acme')).toBeNull()
  })

  it('el estado interno de la pestaña (filtros, lo abierto) no pasa al otro proyecto', async () => {
    const Tab = makeTab({ 1: new Promise(() => {}), 2: new Promise(() => {}) })
    const { rerender } = render(<ProjectScoped projectId={1}><Tab projectId={1} /></ProjectScoped>)
    await act(async () => { screen.getByText('todos').click() })
    expect(screen.getByText('solo-errores')).toBeInTheDocument()
    rerender(<ProjectScoped projectId={2}><Tab projectId={2} /></ProjectScoped>)
    expect(screen.getByText('todos')).toBeInTheDocument()
  })

  it('sin cambiar de proyecto no remonta (re-renders comunes conservan el estado)', async () => {
    const Tab = makeTab({ 1: new Promise(() => {}) })
    const { rerender } = render(<ProjectScoped projectId={1}><Tab projectId={1} /></ProjectScoped>)
    await act(async () => { screen.getByText('todos').click() })
    rerender(<ProjectScoped projectId={1}><Tab projectId={1} /></ProjectScoped>)
    expect(screen.getByText('solo-errores')).toBeInTheDocument()
  })
})
