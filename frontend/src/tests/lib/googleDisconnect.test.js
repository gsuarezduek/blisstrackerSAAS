// Texto del confirm de "desconectar" para lo de Google (lib/googleDisconnect.js):
// dice si se revoca en Google o dónde sigue conectada la cuenta, y para YouTube
// cuándo se borran sus métricas.
import { describe, it, expect } from 'vitest'
import { buildGoogleDisconnectText, GOOGLE_PERMISSIONS_URL } from '../../lib/googleDisconnect'

describe('buildGoogleDisconnectText', () => {
  it('última conexión de la cuenta: avisa que se quita el acceso en Google', () => {
    const t = buildGoogleDisconnectText('¿Desconectar?', { stillConnectedIn: [], unknownAccount: false })
    expect(t).toMatch(/última conexión de esta cuenta de Google/)
  })

  it('sigue conectada en otro lado: la lista y cómo revocar del todo', () => {
    const t = buildGoogleDisconnectText('¿Desconectar?', { stillConnectedIn: ['Google Analytics de Acme', 'tu Google Calendar'], unknownAccount: false })
    expect(t).toMatch(/sigue conectada en: Google Analytics de Acme, tu Google Calendar/)
    expect(t).toContain(GOOGLE_PERMISSIONS_URL)
    expect(t).not.toMatch(/última conexión/)
  })

  it('YouTube: la fecha de borrado y que reconectar antes no pierde nada', () => {
    const t = buildGoogleDisconnectText('¿Desconectar YouTube?', { stillConnectedIn: [], unknownAccount: false, youtubePurgeAfter: '2026-12-16T15:00:00Z' })
    expect(t).toMatch(/se borran el 16 de diciembre/)
    expect(t).toMatch(/no se pierde nada/)
  })

  it('cuenta desconocida o sin vista previa: solo la pregunta', () => {
    expect(buildGoogleDisconnectText('¿Desconectar?', { stillConnectedIn: [], unknownAccount: true })).toBe('¿Desconectar?')
    expect(buildGoogleDisconnectText('¿Desconectar?', null)).toBe('¿Desconectar?')
  })
})
