/**
 * Reacciones de WhatsApp: el backend las guarda como un mensaje más, pero en el
 * hilo van pegadas al mensaje reaccionado, una por lado.
 */
import { describe, test, expect } from 'vitest'
import { groupReactions, canReactTo, reactionAuthor, REACTION_MAX_AGE_MS } from '../../lib/whatsappReactions'

const msg = (id, extra = {}) => ({ id, direction: 'in', createdAt: new Date().toISOString(), waMessageId: `wamid.${id}`, ...extra })
const reaction = (id, targetId, emoji, direction = 'in') => msg(id, { direction, reactionEmoji: emoji, reactionTo: { id: targetId } })

describe('groupReactions', () => {
  test('pega la reacción a su mensaje y la saca del hilo', () => {
    const { byTarget, attached } = groupReactions([msg(1), reaction(2, 1, '👍')])
    expect(byTarget.get(1).in.reactionEmoji).toBe('👍')
    expect([...attached]).toEqual([2])
  })

  test('una por lado: la del contacto y la nuestra conviven; del mismo lado gana la más nueva', () => {
    const { byTarget } = groupReactions([msg(1), reaction(2, 1, '👍'), reaction(3, 1, '❤️', 'out'), reaction(4, 1, '😂')])
    expect(byTarget.get(1).in.reactionEmoji).toBe('😂')
    expect(byTarget.get(1).out.reactionEmoji).toBe('❤️')
  })

  test('si el mensaje reaccionado no está cargado, la reacción queda como burbuja suelta', () => {
    const { byTarget, attached } = groupReactions([reaction(5, 1, '👍'), msg(6, { reactionEmoji: '🙏', reactionTo: null })])
    expect(byTarget.size).toBe(0)
    expect(attached.size).toBe(0)
  })
})

describe('canReactTo', () => {
  test('mensajes normales con id de WhatsApp, de hasta 30 días', () => {
    expect(canReactTo(msg(1))).toBe(true)
    expect(canReactTo(msg(1, { createdAt: new Date(Date.now() - REACTION_MAX_AGE_MS - 1000).toISOString() }))).toBe(false)
  })

  test('no a una reacción ni a un mensaje sin id de WhatsApp', () => {
    expect(canReactTo(reaction(2, 1, '👍'))).toBe(false)
    expect(canReactTo(msg(1, { waMessageId: 'local-123' }))).toBe(false)
  })
})

describe('reactionAuthor', () => {
  test('dice de quién es', () => {
    expect(reactionAuthor({ direction: 'in' })).toBe('El contacto')
    expect(reactionAuthor({ direction: 'out', senderType: 'app_echo' })).toBe('Desde la app de WhatsApp')
    expect(reactionAuthor({ direction: 'out', senderType: 'user', senderUser: { name: 'Ana' } })).toBe('Ana')
  })
})
