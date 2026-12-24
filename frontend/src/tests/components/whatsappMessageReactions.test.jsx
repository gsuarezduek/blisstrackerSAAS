import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import WhatsappMessageList from '../../components/ventas/WhatsappMessageList'

// Reacciones en el hilo de WhatsApp: pegadas al mensaje (no como burbuja aparte)
// y el selector para reaccionar o sacar la nuestra.
const now = new Date().toISOString()
const inbound = { id: 1, direction: 'in', content: 'Hola, ¿tienen turnos?', createdAt: now, waMessageId: 'wamid.1', senderType: 'contact' }

function renderList(messages, props = {}) {
  return render(<WhatsappMessageList messages={messages} loading={false} loadingMore={false} hasMore={false} onLoadMore={vi.fn()} {...props} />)
}

describe('WhatsappMessageList — reacciones', () => {
  it('la reacción va pegada al mensaje, no como burbuja "Reaccionó…"', () => {
    renderList([inbound, { id: 2, direction: 'out', senderType: 'user', reactionEmoji: '👍', reactionTo: { id: 1, content: inbound.content }, createdAt: now, waMessageId: 'wamid.2' }])
    expect(screen.getByText('👍')).toBeInTheDocument()
    expect(screen.queryByText(/Reaccionó/)).toBeNull()
  })

  it('elegir un emoji del selector reacciona a ese mensaje', async () => {
    const onReact = vi.fn().mockResolvedValue()
    renderList([inbound], { onReact, canReact: true })
    fireEvent.click(screen.getByLabelText('Reaccionar'))
    fireEvent.click(screen.getByText('❤️'))
    expect(onReact).toHaveBeenCalledWith(inbound, '❤️')
  })

  it('tocar nuestra reacción la saca', () => {
    const onReact = vi.fn().mockResolvedValue()
    renderList([inbound, { id: 2, direction: 'out', senderType: 'user', reactionEmoji: '👍', reactionTo: { id: 1 }, createdAt: now, waMessageId: 'wamid.2' }], { onReact, canReact: true })
    fireEvent.click(screen.getByLabelText('Sacar la reacción 👍'))
    expect(onReact).toHaveBeenCalledWith(inbound, '')
  })

  it('con la ventana de 24 hs vencida no se ofrece reaccionar', () => {
    renderList([inbound], { onReact: vi.fn(), canReact: false })
    expect(screen.queryByLabelText('Reaccionar')).toBeNull()
  })

  it('si WhatsApp rechaza la reacción, se avisa debajo del mensaje', async () => {
    const onReact = vi.fn().mockRejectedValue({ response: { data: { error: 'No se pudo enviar la reacción por WhatsApp' } } })
    renderList([inbound], { onReact, canReact: true })
    fireEvent.click(screen.getByLabelText('Reaccionar'))
    fireEvent.click(screen.getByText('😂'))
    await waitFor(() => expect(screen.getByText('No se pudo enviar la reacción por WhatsApp')).toBeInTheDocument())
  })
})
