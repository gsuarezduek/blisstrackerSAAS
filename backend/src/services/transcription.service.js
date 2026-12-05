const { toFile } = require('openai')
const { providers } = require('../lib/speechToText')

// Transcripción de audio con varias claves (Reuniones → resumen automático).
//
// Rotación (transcribeAudio): se prueban las claves de lib/speechToText.js en orden
// y, si una falla por algo que otra clave puede resolver — sin saldo, clave
// inválida, rate limit, caída del servidor —, se pasa a la siguiente. Un error del
// propio audio (400: formato, archivo roto) corta en el acto: ninguna clave lo
// arregla. Mismo criterio que los tokens de Apify (socialScrape/_shared.js).
//
// Memoria por clave (keyState): la que falló queda "enfriándose" un rato y va al
// final de la fila, para no gastar un intento contra una clave sin saldo en cada
// transcripción. Igual se la prueba si todas las demás fallan: puede haber vuelto.
//
// Estado para la UI (getTranscriptionStatus): ¿hay al menos una clave usable? Lo usa
// Reuniones para mostrar u ocultar el botón "Grabar" — si todas se quedan sin
// saldo, la grabación se haría igual y recién al subirla fallaría (se descubrió en
// producción con OpenAI: se perdía la reunión grabada). Ni OpenAI ni Groq tienen un
// endpoint de saldo para una API key común, y listar modelos responde bien aunque
// no quede crédito, así que la sonda es una transcripción de 1 s de silencio: sin
// crédito vuelve 429 y no cobra nada, y con crédito cuesta unas centésimas de
// centavo (Groq factura un mínimo de 10 s). Se recorren las claves hasta que una
// responde bien. El resultado se guarda en memoria (Railway corre una sola
// instancia) y la sonda solo se dispara cuando alguien abre Reuniones con el caché
// vencido — nunca por cron. Una transcripción real también lo actualiza.

const OK_TTL_MS = 60 * 60 * 1000        // con alguna clave usable: volver a sondear a la hora
const DOWN_TTL_MS = 10 * 60 * 1000      // ninguna: a los 10 min, para que una recarga se note rápido

// Cuánto se saltea una clave según por qué falló.
const COOLDOWN_MS = {
  no_credits:   10 * 60 * 1000,
  invalid_key:  10 * 60 * 1000,
  rate_limited:  5 * 60 * 1000,
  transient:     1 * 60 * 1000,
}

let cache = null            // { available, reason, checkedAt }
let inflight = null         // sonda en curso, compartida entre requests simultáneos
const keyState = new Map()  // label → { reason, until }

// WAV PCM 16 kHz mono 16-bit de 1 s en silencio (44 bytes de header + 32000 de datos).
function silentWav() {
  const sampleRate = 16000
  const dataSize = sampleRate * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)          // tamaño del bloque fmt
  buf.writeUInt16LE(1, 20)           // PCM
  buf.writeUInt16LE(1, 22)           // mono
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28) // byte rate
  buf.writeUInt16LE(2, 32)           // block align
  buf.writeUInt16LE(16, 34)          // bits por muestra
  buf.write('data', 36)
  buf.writeUInt32LE(dataSize, 40)
  return buf
}

function errorCode(err) {
  return err?.code || err?.error?.code || null
}

// Rate limit común (por minuto/hora/día). Se mira ANTES que el texto del mensaje
// porque el de Groq en el plan gratuito incluye un link a "settings/billing" para
// invitar a pasarse al pago, y eso no es falta de saldo.
function isRateLimit(err) {
  return err?.status === 429 && errorCode(err) === 'rate_limit_exceeded'
}

// Motivo "duro" por el que una clave no sirve (sin saldo, clave inválida), o null
// si es algo pasajero (rate limit, red, 5xx). Mismo formato de error en Groq y OpenAI.
function unavailableReason(err) {
  const status = err?.status
  const message = String(err?.message || '')
  if (status === 401 || status === 403) return 'invalid_key'
  if (isRateLimit(err)) return null
  if (status === 429 && (errorCode(err) === 'insufficient_quota' || /credit|quota|billing|balance/i.test(message))) return 'no_credits'
  return null
}

// ¿Otra clave podría resolverlo? Sí ante saldo/clave/límite/servidor/red; no ante
// un error del pedido en sí (400 formato, 413 tamaño, 415…).
function shouldFailover(err) {
  const status = err?.status
  if (status == null) return true
  return status === 401 || status === 403 || status === 408 || status === 409 || status === 429 || status >= 500
}

function failureKind(err) {
  return unavailableReason(err) || (isRateLimit(err) ? 'rate_limited' : 'transient')
}

function markKey(p, err) {
  const reason = failureKind(err)
  keyState.set(p.label, { reason, until: Date.now() + COOLDOWN_MS[reason] })
  return reason
}

// Las claves sanas primero (en su orden), después las que se están enfriando, de la
// que vuelve antes a la que vuelve después.
function orderedProviders() {
  const now = Date.now()
  const cooling = (p) => { const s = keyState.get(p.label); return s && s.until > now ? s.until : 0 }
  const healthy = providers.filter(p => !cooling(p))
  const resting = providers.filter(p => cooling(p)).sort((a, b) => cooling(a) - cooling(b))
  return [...healthy, ...resting]
}

function setCache(available, reason) {
  cache = { available, reason, checkedAt: Date.now() }
}

function isFresh(entry) {
  if (!entry) return false
  const ttl = entry.available ? OK_TTL_MS : DOWN_TTL_MS
  return Date.now() - entry.checkedAt < ttl
}

// Error que devuelve transcribeAudio cuando ninguna clave pudo. `code` es el que
// viaja al frontend: TRANSCRIPTION_UNAVAILABLE (todas sin saldo o inválidas: se
// esconde el botón) o TRANSCRIPTION_RATE_LIMITED (alguna topada: reintentar luego).
function exhaustedError(code, reason, lastErr) {
  const e = new Error(lastErr?.message || 'Ninguna clave de transcripción pudo procesar el audio')
  e.transcriptionCode = code
  e.reason = reason
  e.cause = lastErr
  return e
}

// Recorre las claves hasta que una transcribe. Devuelve { text, label }.
async function transcribeAudio(buffer, filename, { language } = {}) {
  if (providers.length === 0) throw exhaustedError('TRANSCRIPTION_UNAVAILABLE', 'not_configured', null)

  const kinds = []
  let lastErr = null
  const order = orderedProviders()
  for (let i = 0; i < order.length; i++) {
    const p = order[i]
    try {
      const result = await p.client.audio.transcriptions.create({
        file: await toFile(buffer, filename),
        model: p.model,
        ...(language ? { language } : {}),
      })
      keyState.delete(p.label)
      setCache(true, null)
      return { text: result.text || '', label: p.label }
    } catch (err) {
      if (!shouldFailover(err)) throw err
      lastErr = err
      const kind = markKey(p, err)
      kinds.push(kind)
      const next = i < order.length - 1 ? ', probando con la siguiente' : ''
      console.warn(`[transcription] ${p.label} falló (${kind}: ${err?.status ?? 'sin status'} ${err?.message ?? ''})${next}`)
    }
  }

  if (kinds.every(k => k === 'no_credits' || k === 'invalid_key')) {
    const reason = kinds.includes('no_credits') ? 'no_credits' : 'invalid_key'
    setCache(false, reason)
    throw exhaustedError('TRANSCRIPTION_UNAVAILABLE', reason, lastErr)
  }
  if (kinds.includes('rate_limited')) throw exhaustedError('TRANSCRIPTION_RATE_LIMITED', 'rate_limited', lastErr)
  throw lastErr
}

async function probe() {
  const kinds = []
  for (const p of orderedProviders()) {
    try {
      await p.client.audio.transcriptions.create({ file: await toFile(silentWav(), 'probe.wav'), model: p.model })
      keyState.delete(p.label)
      return { available: true, reason: null }
    } catch (err) {
      kinds.push(markKey(p, err))
    }
  }
  if (kinds.every(k => k === 'no_credits' || k === 'invalid_key')) {
    return { available: false, reason: kinds.includes('no_credits') ? 'no_credits' : 'invalid_key' }
  }
  // Alguna falló por algo pasajero (rate limit, red): no se esconde la función —
  // mejor un botón que falla una vez que ocultarla por un timeout.
  console.error('[transcription] la sonda no tuvo éxito con ninguna clave, pero al menos una falló por algo pasajero:', kinds.join(', '))
  return { available: true, reason: null }
}

async function getTranscriptionStatus() {
  if (providers.length === 0) return { available: false, reason: 'not_configured' }
  if (isFresh(cache)) return { available: cache.available, reason: cache.reason }
  if (!inflight) {
    inflight = probe()
      .then(result => { setCache(result.available, result.reason); return result })
      .finally(() => { inflight = null })
  }
  const result = await inflight
  return { available: result.available, reason: result.reason }
}

function _resetForTests() { cache = null; inflight = null; keyState.clear() }

module.exports = {
  getTranscriptionStatus, transcribeAudio,
  unavailableReason, isRateLimit, shouldFailover, silentWav,
  _resetForTests,
}
