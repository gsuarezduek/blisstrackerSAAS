import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import TaskContentPieceLink, { taskPieceThumbUrl } from '../../../components/contenido/TaskContentPieceLink'
import { dashboardSendState } from '../../../components/contenido/dashboardSendState'

const sofia = { id: 5, name: 'Sofía Pérez' }
const bruno = { id: 3, name: 'Bruno Díaz' }

describe('dashboardSendState (modal de la pieza)', () => {
  it('sin tramos y con responsable: ofrece enviar a esa persona', () => {
    const s = dashboardSendState({ owner: sofia, currentTask: null })
    expect(s).toMatchObject({ kind: 'button', label: 'Enviar al dashboard de Sofía' })
    expect(s.disabled).toBeFalsy()
  })

  it.each(['PENDING', 'PAUSED', 'BLOCKED', 'IN_PROGRESS'])(
    'con una tarea %s de la misma responsable: dice que ya está enviada, sin botón',
    (status) => {
      const s = dashboardSendState({ owner: sofia, currentTask: { status, user: sofia } })
      expect(s).toEqual({ kind: 'sent', user: sofia, status })
    },
  )

  it('si cambió el responsable y la tarea anterior quedó abierta: ofrece pasársela', () => {
    const s = dashboardSendState({ owner: sofia, currentTask: { status: 'PENDING', user: bruno } })
    expect(s).toMatchObject({ kind: 'button', label: 'Pasársela a Sofía' })
    expect(s.title).toMatch(/Bruno Díaz/)
  })

  it('si otra persona la tiene en curso: no ofrece enviar', () => {
    const s = dashboardSendState({ owner: sofia, currentTask: { status: 'IN_PROGRESS', user: bruno } })
    expect(s).toEqual({ kind: 'working', user: bruno })
  })

  it('si su tarea anterior ya se completó: ofrece enviar de nuevo', () => {
    const s = dashboardSendState({ owner: sofia, currentTask: { status: 'COMPLETED', user: sofia } })
    expect(s).toMatchObject({ kind: 'button', label: 'Enviar de nuevo a Sofía' })
  })

  it('sin responsable: botón deshabilitado', () => {
    expect(dashboardSendState({ owner: null, currentTask: null })).toMatchObject({ kind: 'button', disabled: true })
  })
})

describe('TaskContentPieceLink (tarea que viene de una pieza)', () => {
  const base = {
    id: 9, project: { id: 1, name: 'Pastiza' },
    contentPiece: { id: 10, title: 'Reel de lanzamiento', status: 'produccion', networks: '["instagram"]', scheduledDate: null, deletedAt: null, assets: [] },
  }
  const renderIt = task => render(<MemoryRouter><TaskContentPieceLink task={task} /></MemoryRouter>)

  it('linkea a la pieza y muestra título y estado', () => {
    renderIt(base)
    const link = screen.getByRole('link')
    expect(link.getAttribute('href')).toBe('/contenido?projectId=1&piece=10')
    expect(link.textContent).toMatch(/Reel de lanzamiento/)
    expect(screen.getByText('En producción')).toBeTruthy()
  })

  it('con una imagen cargada muestra la miniatura; con un video, su póster', () => {
    expect(taskPieceThumbUrl({ assets: [{ publicId: 'abc', kind: 'image' }] })).toMatch(/\/api\/public\/content-asset\/abc$/)
    expect(taskPieceThumbUrl({ assets: [{ publicId: 'vid', kind: 'video' }] })).toMatch(/\/content-asset\/vid\?poster=1$/)
    expect(taskPieceThumbUrl({ assets: [] })).toBeNull()

    const { container } = renderIt({ ...base, contentPiece: { ...base.contentPiece, assets: [{ publicId: 'abc', kind: 'image' }] } })
    expect(container.querySelector('img').getAttribute('src')).toMatch(/content-asset\/abc$/)
  })

  it('una pieza publicada no marca la fecha como atrasada', () => {
    renderIt({ ...base, contentPiece: { ...base.contentPiece, status: 'publicado', scheduledDate: '2020-01-01' } })
    expect(screen.queryByText(/se publicaba/)).toBeNull()
  })

  it('una pieza en la papelera se muestra sin link', () => {
    renderIt({ ...base, contentPiece: { ...base.contentPiece, deletedAt: '2026-12-01T00:00:00Z' } })
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByText('en la papelera')).toBeTruthy()
  })
})
