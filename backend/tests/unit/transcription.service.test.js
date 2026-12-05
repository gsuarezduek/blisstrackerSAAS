// Transcripción de audio de Reuniones: rotación entre claves (Groq ×3 + OpenAI de
// respaldo) y el estado que decide si se muestra el botón "Grabar".
// Ver services/transcription.service.js y lib/speechToText.js.

const mockCalls = { GROQ_API_KEY: jest.fn(), GROQ_API_KEY2: jest.fn(), GROQ_API_KEY3: jest.fn() }
jest.mock('../../src/lib/speechToText', () => {
  const mk = (label) => ({
    label, provider: 'groq', model: 'whisper-large-v3-turbo',
    client: { audio: { transcriptions: { create: (...a) => mockCalls[label](...a) } } },
  })
  return { providers: [mk('GROQ_API_KEY'), mk('GROQ_API_KEY2'), mk('GROQ_API_KEY3')] }
})

const svc = require('../../src/services/transcription.service')

function apiError(status, message, code) {
  const e = new Error(message)
  e.status = status
  if (code) e.code = code
  return e
}
const noCredits   = () => apiError(429, '429 You have no credits remaining. Add credits to continue')
const rateLimited = () => apiError(429, 'Rate limit reached for model `whisper-large-v3-turbo` on audio seconds per hour (ASH). Upgrade at https://console.groq.com/settings/billing', 'rate_limit_exceeded')
const badKey      = () => apiError(401, 'Invalid API Key')
const [k1, k2, k3] = ['GROQ_API_KEY', 'GROQ_API_KEY2', 'GROQ_API_KEY3'].map(l => mockCalls[l])

beforeEach(() => {
  Object.values(mockCalls).forEach(m => m.mockReset())
  svc._resetForTests()
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

describe('clasificación de errores', () => {
  it('sin crédito (mensaje de OpenAI o código insufficient_quota) → no_credits', () => {
    expect(svc.unavailableReason(noCredits())).toBe('no_credits')
    expect(svc.unavailableReason(apiError(429, 'x', 'insufficient_quota'))).toBe('no_credits')
  })
  it('clave inválida → invalid_key', () => {
    expect(svc.unavailableReason(badKey())).toBe('invalid_key')
  })
  it('rate limit de Groq → no es falta de saldo aunque el mensaje mencione billing', () => {
    expect(svc.unavailableReason(rateLimited())).toBeNull()
    expect(svc.isRateLimit(rateLimited())).toBe(true)
  })
  it('qué errores justifican probar otra clave', () => {
    expect(svc.shouldFailover(noCredits())).toBe(true)
    expect(svc.shouldFailover(rateLimited())).toBe(true)
    expect(svc.shouldFailover(badKey())).toBe(true)
    expect(svc.shouldFailover(apiError(503, 'down'))).toBe(true)
    expect(svc.shouldFailover(new Error('ECONNRESET'))).toBe(true)
    expect(svc.shouldFailover(apiError(400, 'Invalid file format'))).toBe(false)
    expect(svc.shouldFailover(apiError(413, 'too large'))).toBe(false)
  })
})

describe('transcribeAudio: rotación de claves', () => {
  const audio = Buffer.from('fake')

  it('la primera clave funciona: no toca las demás', async () => {
    k1.mockResolvedValue({ text: 'hola' })
    expect(await svc.transcribeAudio(audio, 'a.webm', { language: 'es' })).toEqual({ text: 'hola', label: 'GROQ_API_KEY' })
    expect(k1.mock.calls[0][0]).toMatchObject({ model: 'whisper-large-v3-turbo', language: 'es' })
    expect(k2).not.toHaveBeenCalled()
  })

  it('la primera sin saldo y la segunda topada: transcribe con la tercera', async () => {
    k1.mockRejectedValue(noCredits())
    k2.mockRejectedValue(rateLimited())
    k3.mockResolvedValue({ text: 'ok' })
    expect(await svc.transcribeAudio(audio, 'a.webm')).toEqual({ text: 'ok', label: 'GROQ_API_KEY3' })
  })

  it('una clave que falló se saltea en la próxima transcripción (va al final de la fila)', async () => {
    k1.mockRejectedValue(noCredits())
    k2.mockResolvedValue({ text: 'uno' })
    await svc.transcribeAudio(audio, 'a.webm')
    k2.mockResolvedValue({ text: 'dos' })
    expect((await svc.transcribeAudio(audio, 'a.webm')).label).toBe('GROQ_API_KEY2')
    expect(k1).toHaveBeenCalledTimes(1)
  })

  it('pasado el enfriamiento, la clave vuelve a su lugar', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000)
    k1.mockRejectedValueOnce(noCredits())
    k2.mockResolvedValue({ text: 'x' })
    await svc.transcribeAudio(audio, 'a.webm')
    now.mockReturnValue(1_000_000 + 11 * 60 * 1000)
    k1.mockResolvedValue({ text: 'y' })
    expect((await svc.transcribeAudio(audio, 'a.webm')).label).toBe('GROQ_API_KEY')
  })

  it('una clave enfriándose igual se prueba si las demás fallan', async () => {
    k1.mockRejectedValueOnce(noCredits())
    k2.mockResolvedValueOnce({ text: 'x' })
    await svc.transcribeAudio(audio, 'a.webm')
    k2.mockRejectedValue(noCredits())
    k3.mockRejectedValue(noCredits())
    k1.mockResolvedValue({ text: 'volvió' })
    expect(await svc.transcribeAudio(audio, 'a.webm')).toEqual({ text: 'volvió', label: 'GROQ_API_KEY' })
  })

  it('error del audio (400): corta sin probar otras claves', async () => {
    k1.mockRejectedValue(apiError(400, 'Invalid file format'))
    await expect(svc.transcribeAudio(audio, 'a.webm')).rejects.toMatchObject({ status: 400 })
    expect(k2).not.toHaveBeenCalled()
  })

  it('todas sin saldo o inválidas → TRANSCRIPTION_UNAVAILABLE y el botón se oculta', async () => {
    k1.mockRejectedValue(noCredits())
    k2.mockRejectedValue(badKey())
    k3.mockRejectedValue(noCredits())
    await expect(svc.transcribeAudio(audio, 'a.webm')).rejects.toMatchObject({ transcriptionCode: 'TRANSCRIPTION_UNAVAILABLE', reason: 'no_credits' })
    expect(await svc.getTranscriptionStatus()).toEqual({ available: false, reason: 'no_credits' })
  })

  it('alguna topada y ninguna pudo → TRANSCRIPTION_RATE_LIMITED (el botón sigue)', async () => {
    k1.mockRejectedValue(noCredits())
    k2.mockRejectedValue(rateLimited())
    k3.mockRejectedValue(noCredits())
    await expect(svc.transcribeAudio(audio, 'a.webm')).rejects.toMatchObject({ transcriptionCode: 'TRANSCRIPTION_RATE_LIMITED' })
  })

  it('todas caídas por algo pasajero → se propaga el último error tal cual', async () => {
    k1.mockRejectedValue(apiError(503, 'down'))
    k2.mockRejectedValue(apiError(502, 'bad gateway'))
    k3.mockRejectedValue(apiError(500, 'boom'))
    await expect(svc.transcribeAudio(audio, 'a.webm')).rejects.toMatchObject({ status: 500 })
  })
})

describe('getTranscriptionStatus', () => {
  it('con la primera clave sana: disponible, una sola sonda y no repite dentro del caché', async () => {
    k1.mockResolvedValue({ text: '' })
    expect(await svc.getTranscriptionStatus()).toEqual({ available: true, reason: null })
    expect(await svc.getTranscriptionStatus()).toEqual({ available: true, reason: null })
    expect(k1).toHaveBeenCalledTimes(1)
    expect(k2).not.toHaveBeenCalled()
  })

  it('la primera sin saldo pero la segunda sana: disponible', async () => {
    k1.mockRejectedValue(noCredits())
    k2.mockResolvedValue({ text: '' })
    expect(await svc.getTranscriptionStatus()).toEqual({ available: true, reason: null })
    expect(k3).not.toHaveBeenCalled()
  })

  it('todas sin saldo: no disponible', async () => {
    ;[k1, k2, k3].forEach(k => k.mockRejectedValue(noCredits()))
    expect(await svc.getTranscriptionStatus()).toEqual({ available: false, reason: 'no_credits' })
  })

  it('todas inválidas: invalid_key', async () => {
    ;[k1, k2, k3].forEach(k => k.mockRejectedValue(badKey()))
    expect(await svc.getTranscriptionStatus()).toEqual({ available: false, reason: 'invalid_key' })
  })

  it('ninguna anduvo pero alguna por algo pasajero: se da por disponible', async () => {
    k1.mockRejectedValue(noCredits())
    k2.mockRejectedValue(rateLimited())
    k3.mockRejectedValue(noCredits())
    expect(await svc.getTranscriptionStatus()).toEqual({ available: true, reason: null })
  })

  it('requests simultáneos comparten una sola sonda', async () => {
    k1.mockResolvedValue({ text: '' })
    await Promise.all([svc.getTranscriptionStatus(), svc.getTranscriptionStatus(), svc.getTranscriptionStatus()])
    expect(k1).toHaveBeenCalledTimes(1)
  })

  it('sin saldo vuelve a sondear a los 10 minutos (para notar una recarga)', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000)
    ;[k1, k2, k3].forEach(k => k.mockRejectedValue(noCredits()))
    expect((await svc.getTranscriptionStatus()).available).toBe(false)
    now.mockReturnValue(1_000_000 + 9 * 60 * 1000)
    expect((await svc.getTranscriptionStatus()).available).toBe(false)
    expect(k1).toHaveBeenCalledTimes(1)
    now.mockReturnValue(1_000_000 + 11 * 60 * 1000)
    k2.mockResolvedValue({ text: '' })
    expect((await svc.getTranscriptionStatus()).available).toBe(true)
  })

  it('una transcripción real exitosa deja el estado como disponible', async () => {
    ;[k1, k2, k3].forEach(k => k.mockRejectedValue(noCredits()))
    await svc.getTranscriptionStatus()
    svc._resetForTests()
    k1.mockResolvedValue({ text: 'hola' })
    await svc.transcribeAudio(Buffer.from('x'), 'a.webm')
    expect(await svc.getTranscriptionStatus()).toEqual({ available: true, reason: null })
    expect(k1).toHaveBeenCalledTimes(2) // 1 de la sonda anterior + la transcripción; no hubo sonda nueva
  })
})

describe('sin ninguna clave', () => {
  it('estado not_configured y transcribeAudio → TRANSCRIPTION_UNAVAILABLE', async () => {
    jest.resetModules()
    jest.doMock('../../src/lib/speechToText', () => ({ providers: [] }))
    const fresh = require('../../src/services/transcription.service')
    expect(await fresh.getTranscriptionStatus()).toEqual({ available: false, reason: 'not_configured' })
    await expect(fresh.transcribeAudio(Buffer.from('x'), 'a.webm')).rejects.toMatchObject({ transcriptionCode: 'TRANSCRIPTION_UNAVAILABLE', reason: 'not_configured' })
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

describe('lib/speechToText: buildProviders', () => {
  const { buildProviders } = jest.requireActual('../../src/lib/speechToText')

  it('las tres de Groq en orden y OpenAI al final; el label es el nombre de la variable', () => {
    const list = buildProviders({ GROQ_API_KEY: 'g1', GROQ_API_KEY2: 'g2', GROQ_API_KEY3: 'g3', OPENAI_API_KEY: 'sk' })
    expect(list.map(p => p.label)).toEqual(['GROQ_API_KEY', 'GROQ_API_KEY2', 'GROQ_API_KEY3', 'OPENAI_API_KEY'])
    expect(list[0].client.baseURL).toBe('https://api.groq.com/openai/v1')
    expect(list[0].model).toBe('whisper-large-v3-turbo')
    expect(list[3].model).toBe('whisper-1')
    expect(list.every(p => p.client.maxRetries === 0)).toBe(true)
  })
  it('saltea las que faltan (ej. solo la 2 de Groq)', () => {
    expect(buildProviders({ GROQ_API_KEY2: 'g2' }).map(p => p.label)).toEqual(['GROQ_API_KEY2'])
  })
  it('sin ninguna, lista vacía', () => {
    expect(buildProviders({})).toEqual([])
  })
})
