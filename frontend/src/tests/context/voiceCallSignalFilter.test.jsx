/**
 * Una señal WebRTC (offer/answer/ice) solo se atiende si viene de alguien que el
 * servidor anunció en MI llamada (voice:roster o voice:peer-joined). Antes, un
 * offer de cualquier socket creaba el peer, le agregaba el micrófono y respondía.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, act } from '@testing-library/react'

const handlers = {}
const fakeSocket = {
  connected: true,
  emit: vi.fn(),
  on: vi.fn((event, fn) => { handlers[event] = fn }),
  off: vi.fn(),
}
vi.mock('../../lib/socket', () => ({ connectSocket: () => fakeSocket }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 1 } }) }))
vi.mock('../../lib/audioLevel', () => ({ createSpeakingMonitor: () => ({ stop: vi.fn() }) }))

import { VoiceCallProvider, useVoiceCall } from '../../context/VoiceCallContext'

const peers = []
class FakePeer {
  constructor() {
    this.remoteDescription = null
    this.addTrack = vi.fn()
    this.getSenders = () => []
    this.close = vi.fn()
    peers.push(this)
  }
  async setRemoteDescription(d) { this.remoteDescription = d }
  async createAnswer() { return { type: 'answer', sdp: 'a' } }
  async createOffer() { return { type: 'offer', sdp: 'o' } }
  async setLocalDescription() {}
  async addIceCandidate() {}
}

let api
function Grab() { api = useVoiceCall(); return null }

// happy-dom no trae un localStorage con la API completa: uno en memoria.
function memoryStorage() {
  const m = new Map()
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), clear: () => m.clear() }
}

beforeEach(() => {
  peers.length = 0
  fakeSocket.emit.mockClear()
  globalThis.RTCPeerConnection = FakePeer
  globalThis.RTCSessionDescription = function (d) { return d }
  globalThis.RTCIceCandidate = function (c) { return c }
  Object.defineProperty(globalThis.navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [], getAudioTracks: () => [] }) },
  })
  vi.stubGlobal('localStorage', memoryStorage())
})

async function startCall() {
  render(<VoiceCallProvider><Grab /></VoiceCallProvider>)
  await act(async () => { await api.joinCall({ id: 7, slug: 'sala', name: 'Sala' }) })
}

const offer = (from) => ({ from, signal: { type: 'offer', sdp: 'x' } })

describe('VoiceCallContext — señales de voz', () => {
  test('un offer de alguien que no está en la llamada se ignora', async () => {
    await startCall()
    await act(async () => { await handlers['voice:signal'](offer('extraño')) })
    expect(peers).toHaveLength(0)
    expect(fakeSocket.emit).not.toHaveBeenCalledWith('voice:signal', expect.anything())
  })

  test('un offer de quien entró a la llamada se responde', async () => {
    await startCall()
    await act(async () => { handlers['voice:peer-joined']({ socketId: 'peer-1', userId: 2, name: 'Beto', muted: false }) })
    await act(async () => { await handlers['voice:signal'](offer('peer-1')) })
    expect(peers).toHaveLength(1)
    expect(fakeSocket.emit).toHaveBeenCalledWith('voice:signal', { to: 'peer-1', signal: { type: 'answer', sdp: { type: 'answer', sdp: 'a' } } })
  })

  test('quien se fue de la llamada deja de ser atendido', async () => {
    await startCall()
    await act(async () => { await handlers['voice:roster']({ channelId: 7, participants: [{ socketId: 'peer-2', userId: 3, name: 'Caro' }] }) })
    await act(async () => { handlers['voice:peer-left']({ socketId: 'peer-2' }) })
    peers.length = 0
    await act(async () => { await handlers['voice:signal'](offer('peer-2')) })
    expect(peers).toHaveLength(0)
  })
})
