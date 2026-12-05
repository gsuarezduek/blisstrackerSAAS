// Estado de la transcripción de audio (Reuniones → resumen automático): decide si se
// muestra el botón "Grabar". Ver services/transcription.service.js.

const mockCreate = jest.fn()
jest.mock('../../src/lib/openai', () => ({
  openai: { audio: { transcriptions: { create: (...a) => mockCreate(...a) } } },
}))

const svc = require('../../src/services/transcription.service')

function apiError(status, message, code) {
  const e = new Error(message)
  e.status = status
  if (code) e.code = code
  return e
}

beforeEach(() => {
  mockCreate.mockReset()
  svc._resetForTests()
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

describe('unavailableReason', () => {
  it('sin crédito (mensaje actual de OpenAI) → no_credits', () => {
    expect(svc.unavailableReason(apiError(429, '429 You have no credits remaining. Add credits to continue'))).toBe('no_credits')
  })
  it('insufficient_quota por código → no_credits', () => {
    expect(svc.unavailableReason(apiError(429, 'whatever', 'insufficient_quota'))).toBe('no_credits')
  })
  it('key inválida → invalid_key', () => {
    expect(svc.unavailableReason(apiError(401, 'Incorrect API key'))).toBe('invalid_key')
  })
  it('rate limit común y errores 5xx → null (pasajeros)', () => {
    expect(svc.unavailableReason(apiError(429, 'Rate limit reached for requests', 'rate_limit_exceeded'))).toBeNull()
    expect(svc.unavailableReason(apiError(500, 'Internal error'))).toBeNull()
    expect(svc.unavailableReason(new Error('ECONNRESET'))).toBeNull()
  })
})

describe('getTranscriptionStatus', () => {
  it('con saldo: disponible, y no vuelve a sondear dentro del caché', async () => {
    mockCreate.mockResolvedValue({ text: '' })
    expect(await svc.getTranscriptionStatus()).toEqual({ available: true, reason: null })
    expect(await svc.getTranscriptionStatus()).toEqual({ available: true, reason: null })
    expect(mockCreate).toHaveBeenCalledTimes(1)
  })

  it('sin saldo: no disponible', async () => {
    mockCreate.mockRejectedValue(apiError(429, 'You have no credits remaining.'))
    expect(await svc.getTranscriptionStatus()).toEqual({ available: false, reason: 'no_credits' })
  })

  it('error pasajero: se da por disponible (no esconde la función)', async () => {
    mockCreate.mockRejectedValue(apiError(503, 'Service unavailable'))
    expect(await svc.getTranscriptionStatus()).toEqual({ available: true, reason: null })
  })

  it('requests simultáneos comparten una sola sonda', async () => {
    mockCreate.mockResolvedValue({ text: '' })
    await Promise.all([svc.getTranscriptionStatus(), svc.getTranscriptionStatus(), svc.getTranscriptionStatus()])
    expect(mockCreate).toHaveBeenCalledTimes(1)
  })

  it('sin saldo vuelve a sondear a los 10 minutos (para notar una recarga)', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000)
    mockCreate.mockRejectedValueOnce(apiError(429, 'no credits remaining'))
    expect((await svc.getTranscriptionStatus()).available).toBe(false)
    now.mockReturnValue(1_000_000 + 9 * 60 * 1000)
    expect((await svc.getTranscriptionStatus()).available).toBe(false)
    expect(mockCreate).toHaveBeenCalledTimes(1)
    now.mockReturnValue(1_000_000 + 11 * 60 * 1000)
    mockCreate.mockResolvedValueOnce({ text: '' })
    expect((await svc.getTranscriptionStatus()).available).toBe(true)
    expect(mockCreate).toHaveBeenCalledTimes(2)
  })

  it('un 429 de saldo en una transcripción real marca el estado sin sondear', async () => {
    mockCreate.mockResolvedValue({ text: '' })
    await svc.getTranscriptionStatus()
    expect(svc.markUnavailableFrom(apiError(429, 'You have no credits remaining.'))).toBe('no_credits')
    expect(await svc.getTranscriptionStatus()).toEqual({ available: false, reason: 'no_credits' })
    expect(mockCreate).toHaveBeenCalledTimes(1)
  })

  it('un error pasajero en la transcripción real no cambia el estado', async () => {
    expect(svc.markUnavailableFrom(apiError(500, 'boom'))).toBeNull()
  })
})

describe('getTranscriptionStatus sin OPENAI_API_KEY', () => {
  it('not_configured, sin llamar a nada', async () => {
    jest.resetModules()
    jest.doMock('../../src/lib/openai', () => ({ openai: null }))
    const fresh = require('../../src/services/transcription.service')
    expect(await fresh.getTranscriptionStatus()).toEqual({ available: false, reason: 'not_configured' })
  })
})

describe('silentWav', () => {
  it('es un WAV válido de 1 s', () => {
    const buf = svc.silentWav()
    expect(buf.toString('ascii', 0, 4)).toBe('RIFF')
    expect(buf.toString('ascii', 8, 12)).toBe('WAVE')
    expect(buf.length).toBe(44 + 32000)
  })
})
