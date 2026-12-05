const speech = require('../lib/speechToText')

// ¿Se puede transcribir audio ahora mismo? Lo usa Reuniones para mostrar u ocultar
// el botón "Grabar" del resumen automático: si la cuenta del proveedor (Groq u
// OpenAI, ver lib/speechToText.js) se queda sin saldo, la grabación se hace igual y
// recién al subirla falla (429). Eso se descubrió en producción con OpenAI: se
// perdía la reunión grabada.
//
// Ni OpenAI ni Groq tienen un endpoint de saldo para una API key común, y listar
// modelos responde bien aunque no quede crédito. Lo único que confirma el saldo es
// una llamada facturable, así que la sonda es una transcripción de 1 segundo de
// silencio: sin crédito vuelve 429 y no cobra nada, y con crédito cuesta unas
// centésimas de centavo (Groq factura un mínimo de 10 s por request). El resultado se guarda en memoria
// (Railway corre una sola instancia) y la sonda solo se dispara cuando alguien abre
// Reuniones con el caché vencido — nunca por cron.
//
// Además, un 429 de saldo en una transcripción real marca el estado al instante
// (markUnavailableFrom), sin esperar a que venza el caché.

const OK_TTL_MS = 60 * 60 * 1000        // con saldo: volver a sondear a la hora
const DOWN_TTL_MS = 10 * 60 * 1000      // sin saldo: a los 10 min, para que una recarga se note rápido

let cache = null      // { available, reason, checkedAt }
let inflight = null   // sonda en curso, compartida entre requests simultáneos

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

// Rate limit común (por minuto/hora/día). Pasajero: no esconde el botón. Se mira
// ANTES que el texto del mensaje porque el de Groq en el plan gratuito incluye un
// link a "settings/billing" para invitar a pasarse al pago.
function isRateLimit(err) {
  return err?.status === 429 && errorCode(err) === 'rate_limit_exceeded'
}

// Clasifica un error del SDK (mismo formato para Groq y OpenAI). Devuelve el motivo
// si dice que el servicio no se puede usar (sin saldo, key inválida) y null si es
// algo pasajero (rate limit, caída de red, 5xx), que no justifica esconder el botón.
function unavailableReason(err) {
  const status = err?.status
  const message = String(err?.message || '')
  if (status === 401 || status === 403) return 'invalid_key'
  if (isRateLimit(err)) return null
  if (status === 429 && (errorCode(err) === 'insufficient_quota' || /credit|quota|billing|balance/i.test(message))) return 'no_credits'
  return null
}

function isFresh(entry) {
  if (!entry) return false
  const ttl = entry.available ? OK_TTL_MS : DOWN_TTL_MS
  return Date.now() - entry.checkedAt < ttl
}

async function probe() {
  const { toFile } = require('openai')
  try {
    await speech.client.audio.transcriptions.create({
      file: await toFile(silentWav(), 'probe.wav'),
      model: speech.model,
    })
    return { available: true, reason: null }
  } catch (err) {
    const reason = unavailableReason(err)
    if (reason) return { available: false, reason }
    // Error pasajero: no lo damos por caído (mejor un botón que falla una vez que
    // esconder la función por un timeout).
    console.error('[transcription] la sonda falló por un error pasajero:', err?.status, err?.message)
    return { available: true, reason: null }
  }
}

async function getTranscriptionStatus() {
  if (!speech.client) return { available: false, reason: 'not_configured' }
  if (isFresh(cache)) return { available: cache.available, reason: cache.reason }
  if (!inflight) {
    inflight = probe()
      .then(result => { cache = { ...result, checkedAt: Date.now() }; return result })
      .finally(() => { inflight = null })
  }
  const result = await inflight
  return { available: result.available, reason: result.reason }
}

// Lo llama la transcripción real cuando falla: si el error es de saldo/key, actualiza
// el estado y devuelve el motivo (para responder un mensaje claro); si no, null.
function markUnavailableFrom(err) {
  const reason = unavailableReason(err)
  if (reason) cache = { available: false, reason, checkedAt: Date.now() }
  return reason
}

function _resetForTests() { cache = null; inflight = null }

module.exports = { getTranscriptionStatus, markUnavailableFrom, unavailableReason, isRateLimit, silentWav, _resetForTests }
