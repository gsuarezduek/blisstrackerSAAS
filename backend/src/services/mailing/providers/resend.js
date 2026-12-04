// Proveedor Resend con la API key DEL CLIENTE (no la de la plataforma, que vive
// en services/email/_shared.js y manda los mails transaccionales de BlissTracker).
const { Resend } = require('resend')

const BATCH_SIZE = 100 // tope de la Batch API de Resend
const BATCH_DELAY_MS = 600 // Resend limita por requests/seg por cuenta (default 2 rps)

const sleep = ms => new Promise(r => setTimeout(r, ms))

function client(creds) {
  if (!creds?.apiKey) throw Object.assign(new Error('Falta la API key de Resend'), { fatal: true })
  return new Resend(creds.apiKey)
}

// Errores de toda la request (no de un mail puntual). Auth/permisos invalidan la
// configuración entera; rate limit y 5xx se reintentan más tarde. Cuota agotada
// (429 daily_quota_exceeded / monthly_quota_exceeded) se marca aparte: no es un
// fallo del destinatario, así que el dispatcher la reprograma para cuando se
// renueva la cuota sin gastar intentos.
function classify(error) {
  const status = Number(error?.statusCode) || 0
  const name = String(error?.name || '')
  if (/daily_quota_exceeded/i.test(name)) return { retryable: true, fatal: false, quota: 'daily' }
  if (/monthly_quota_exceeded/i.test(name)) return { retryable: true, fatal: false, quota: 'monthly' }
  if (status === 401 || status === 403 || /api_key|restricted|unauthorized|forbidden/i.test(name)) {
    return { retryable: false, fatal: true }
  }
  if (status === 429 || status >= 500 || /rate_limit|application_error|internal_server/i.test(name) || !status) {
    return { retryable: true, fatal: false }
  }
  return { retryable: false, fatal: false }
}

/**
 * @param {object} creds    { apiKey }
 * @param {Array}  messages [{ from, replyTo, to, subject, html, text, headers }]
 * @returns {Promise<Array<{ ok, messageId?, error?, retryable?, fatal? }>>} mismo orden que `messages`
 */
async function sendBatch(creds, messages) {
  const resend = client(creds)
  const results = []
  for (let i = 0; i < messages.length; i += BATCH_SIZE) {
    const chunk = messages.slice(i, i + BATCH_SIZE)
    if (i > 0) await sleep(BATCH_DELAY_MS)
    let res
    try {
      res = await resend.batch.send(
        chunk.map(m => ({
          from: m.from, to: [m.to], subject: m.subject, html: m.html, text: m.text,
          headers: m.headers, ...(m.replyTo ? { replyTo: m.replyTo } : {}),
        })),
        { batchValidation: 'permissive' },
      )
    } catch (err) {
      res = { error: { message: err.message, name: 'network_error' } }
    }
    if (res?.error) {
      const c = classify(res.error)
      for (let k = 0; k < chunk.length; k++) results.push({ ok: false, error: res.error.message || 'Error de Resend', ...c })
      // Una key inválida no se arregla en el próximo chunk.
      if (c.fatal) {
        for (let k = i + BATCH_SIZE; k < messages.length; k++) results.push({ ok: false, error: res.error.message, ...c })
        return results
      }
      continue
    }
    // Modo permissive: los inválidos vuelven en `errors` con su índice y el resto
    // se manda. `data` trae los ids de los enviados, en el orden del lote.
    const failed = new Map((res?.data?.errors || []).map(e => [e.index, e.message]))
    const ids = (res?.data?.data || []).map(d => d.id)
    let idPos = 0
    for (let k = 0; k < chunk.length; k++) {
      if (failed.has(k)) results.push({ ok: false, error: failed.get(k) || 'Rechazado por Resend', retryable: false })
      else results.push({ ok: true, messageId: ids[idPos++] || null })
    }
  }
  return results
}

// ─── Plan y consumo de la cuenta (GET /usage) ───────────────────────────────
// La API no devuelve el nombre del plan: se deduce de los límites. El tope diario
// solo existe en el plan gratuito (100/día); en cualquier plan pago es `null`. El
// mensual siempre viene y escala con el plan (3.000 en Free, 50.000 en Pro…).
// Requiere una key con acceso completo; con una de solo envío devuelve 401/403.
// El SDK (6.x) todavía no trae `usage`, así que va por fetch.
const USAGE_URL = 'https://api.resend.com/usage'
const USAGE_TIMEOUT_MS = 8000

function numOrNull(v) {
  return Number.isFinite(Number(v)) && v !== null ? Number(v) : null
}

/** Normaliza la respuesta de GET /usage a lo que usa Mailing. */
function parseUsage(raw) {
  const daily = raw?.emails?.daily || {}
  const monthly = raw?.emails?.monthly || {}
  const dailyLimit = numOrNull(daily.limit)
  const monthlyLimit = numOrNull(monthly.limit)
  return {
    plan: dailyLimit != null ? 'free' : 'paid',
    daily: { limit: dailyLimit, used: numOrNull(daily.used) ?? 0, resetsAt: daily.resets_at || null },
    monthly: { limit: monthlyLimit, used: numOrNull(monthly.used) ?? 0, resetsAt: monthly.resets_at || null },
  }
}

/**
 * Consumo y límites de la cuenta del cliente.
 * @returns {Promise<{ ok: true, usage } | { ok: false, restricted?: boolean, error }>}
 */
async function usage(creds) {
  if (!creds?.apiKey) return { ok: false, error: 'Falta la API key de Resend' }
  try {
    const res = await fetch(USAGE_URL, {
      headers: { Authorization: `Bearer ${creds.apiKey}` },
      signal: AbortSignal.timeout(USAGE_TIMEOUT_MS),
    })
    const body = await res.json().catch(() => null)
    if (res.status === 401 || res.status === 403) {
      return { ok: false, restricted: /restricted/i.test(body?.name || body?.message || '') || res.status === 403, error: body?.message || 'Sin permiso para leer el consumo' }
    }
    if (!res.ok || !body) return { ok: false, error: body?.message || `Resend respondió ${res.status}` }
    return { ok: true, usage: parseUsage(body) }
  } catch (err) {
    return { ok: false, error: err.message }
  }
}

/** Lo que se guarda junto a la credencial: los límites del plan (no el consumo). */
function accountQuotaFrom(u) {
  return { plan: u.plan, daily: u.daily.limit, monthly: u.monthly.limit, checkedAt: new Date().toISOString() }
}

/**
 * Valida la key y el dominio del remitente. Si la key tiene permisos completos,
 * además crea (una sola vez) el webhook de entregas/rebotes/quejas en la cuenta
 * del cliente — así no tiene que configurarlo a mano.
 */
async function verify(creds, { fromEmail, webhookUrl, webhookId }) {
  const resend = client(creds)
  const warnings = []
  const info = {}

  const { data, error } = await resend.domains.list()
  if (error) {
    const restricted = /restricted/i.test(error.name || '') || /restricted/i.test(error.message || '')
    if (!restricted) throw new Error(`Resend rechazó la API key: ${error.message}`)
    warnings.push('La API key es de solo envío: no pudimos revisar el dominio ni crear el webhook de rebotes. Usá una key con acceso completo o cargá el secreto del webhook a mano.')
    return { warnings, info: { restrictedKey: true } }
  }

  const domain = String(fromEmail || '').split('@')[1]?.toLowerCase()
  const domains = data?.data || []
  const match = domains.find(d => d.name?.toLowerCase() === domain)
  info.domain = match ? { name: match.name, status: match.status } : null
  if (!match) throw new Error(`El dominio "${domain}" no está agregado en esta cuenta de Resend.`)
  if (match.status !== 'verified') throw new Error(`El dominio "${domain}" todavía no está verificado en Resend (estado: ${match.status}).`)
  if (match.open_tracking || match.click_tracking) {
    warnings.push('El dominio tiene activado el tracking propio de Resend. Desactivalo (Domains → Configuration): BlissTracker ya mide aperturas y clics, y con los dos activos los links se reescriben dos veces.')
  }

  // Plan de la cuenta: con el tope diario del plan gratuito (100) el envío se
  // traba al tercer o cuarto día de calentamiento si no lo sabemos de antemano.
  const u = await usage(creds)
  if (u.ok) {
    info.usage = u.usage
    info.accountQuota = accountQuotaFrom(u.usage)
    const m = u.usage.monthly
    if (m.limit && m.used >= m.limit) {
      warnings.push(`La cuenta de Resend ya usó todo su cupo del mes (${m.used} de ${m.limit}). Hasta que se renueve${m.resetsAt ? ` (${m.resetsAt.slice(0, 10)})` : ''} no sale ningún mail, salvo que tenga el pago por uso activado.`)
    }
  } else {
    warnings.push(`No pudimos leer el plan de la cuenta de Resend (${u.error}): el envío no va a respetar sus topes de antemano.`)
  }

  let webhook = null
  if (!webhookId && webhookUrl) {
    if (!/^https:\/\//.test(webhookUrl)) {
      warnings.push('No se creó el webhook de rebotes: el backend no tiene una URL pública https (BACKEND_URL).')
    } else {
      const w = await resend.webhooks.create({
        endpoint: webhookUrl,
        events: ['email.delivered', 'email.bounced', 'email.complained'],
      })
      if (w.error) warnings.push(`No se pudo crear el webhook de rebotes en Resend: ${w.error.message}`)
      else webhook = { id: w.data.id, secret: w.data.signing_secret }
    }
  }
  return { warnings, info, webhook }
}

module.exports = { sendBatch, verify, classify, usage, parseUsage, accountQuotaFrom, PER_TICK: 200, supportsWebhooks: true }
