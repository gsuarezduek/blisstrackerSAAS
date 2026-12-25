const prisma = require('../lib/prisma')
const { getSettings } = require('../lib/platformSettings')
const { monthRange } = require('./whatsappUsage.service')

// Estimación de lo que Meta le cobra a cada número de WhatsApp en un mes. Es
// una aproximación: la factura real la hace Meta a la cuenta del cliente, con
// la tarifa de cada país. Reglas que se aplican (vigentes desde el 1/10/2026):
//
// - Se cobra por mensaje ENTREGADO (status delivered o read). Lo que falló, o
//   lo que quedó en "sent" sin confirmación, no se cuenta.
// - Mensajes de servicio: los libres dentro de la ventana de 24 h, incluidas
//   las respuestas del bot. Los primeros 1.000 del mes son gratis por número.
// - Plantillas: cada categoría (marketing, utilidad, autenticación) tiene su
//   tarifa. Una plantilla sin categoría registrada (mensajes anteriores a
//   2026-12-24) se cotiza como marketing, la más cara, para no subestimar.
// - Los ecos (senderType 'app_echo') salieron desde la app del celular, no por
//   la API: no se cuentan.
// - Ventana de un anuncio click-to-WhatsApp: lo que se manda dentro de la
//   ventana gratis no se cobra. Se aproxima con las conversaciones que
//   llegaron por un anuncio (attributionSource 'meta_referral') y las primeras
//   72 h desde que entraron. Meta la extiende en algunos casos; con 72 h la
//   estimación queda del lado de cobrar de más, no de menos.

const FREE_SERVICE_MESSAGES_PER_MONTH = 1000
const CTWA_FREE_WINDOW_MS = 72 * 60 * 60 * 1000
const BILLED_STATUSES = new Set(['delivered', 'read'])
const TEMPLATE_CATEGORIES = ['MARKETING', 'UTILITY', 'AUTHENTICATION']

const RATE_KEYS = {
  SERVICE: 'whatsappServiceRateUsd',
  MARKETING: 'whatsappMarketingRateUsd',
  UTILITY: 'whatsappUtilityRateUsd',
  AUTHENTICATION: 'whatsappAuthenticationRateUsd',
}

async function getMetaRates() {
  const s = await getSettings([...Object.values(RATE_KEYS), 'whatsappRatesDate'])
  const rates = Object.fromEntries(Object.entries(RATE_KEYS).map(([cat, key]) => [cat, Number(s[key]) || 0]))
  return { rates, ratesDate: s.whatsappRatesDate || null, configured: Object.values(rates).some(r => r > 0) }
}

function round(n) {
  return Math.round(n * 10000) / 10000
}

function emptyAccount(accountId) {
  return {
    accountId,
    service: { delivered: 0, freeWindow: 0, freeTier: 0, billable: 0, costUsd: 0 },
    templates: Object.fromEntries(TEMPLATE_CATEGORIES.map(c => [c, { delivered: 0, freeWindow: 0, billable: 0, costUsd: 0 }])),
    templatesWithoutCategory: 0,
    totalUsd: 0,
  }
}

function inCtwaWindow(m) {
  const conv = m.conversation
  if (conv?.attributionSource !== 'meta_referral' || !conv.attributedAt) return false
  const t = new Date(m.createdAt) - new Date(conv.attributedAt)
  return t >= 0 && t <= CTWA_FREE_WINDOW_MS
}

/**
 * Función pura: mensajes salientes de un mes → estimación por número.
 * Cada mensaje: { status, viaTemplate, templateCategory, senderType, createdAt,
 * conversation: { accountId, attributionSource, attributedAt } }.
 */
function estimateFromMessages(messages, rates) {
  const byAccount = new Map()
  const sorted = [...messages].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
  for (const m of sorted) {
    if (m.senderType === 'app_echo' || !BILLED_STATUSES.has(m.status)) continue
    const accountId = m.conversation?.accountId ?? null
    if (!byAccount.has(accountId)) byAccount.set(accountId, emptyAccount(accountId))
    const acc = byAccount.get(accountId)
    const free = inCtwaWindow(m)

    if (m.viaTemplate) {
      let cat = String(m.templateCategory || '').toUpperCase()
      if (!TEMPLATE_CATEGORIES.includes(cat)) { acc.templatesWithoutCategory++; cat = 'MARKETING' }
      const t = acc.templates[cat]
      t.delivered++
      if (free) t.freeWindow++
      else { t.billable++; t.costUsd += rates[cat] || 0 }
    } else {
      const s = acc.service
      s.delivered++
      // Los 1.000 gratis se consumen en orden de envío; la ventana del anuncio no los gasta.
      if (free) s.freeWindow++
      else if (s.freeTier < FREE_SERVICE_MESSAGES_PER_MONTH) s.freeTier++
      else { s.billable++; s.costUsd += rates.SERVICE || 0 }
    }
  }

  const accounts = [...byAccount.values()].map(acc => {
    acc.service.costUsd = round(acc.service.costUsd)
    for (const c of TEMPLATE_CATEGORIES) acc.templates[c].costUsd = round(acc.templates[c].costUsd)
    acc.totalUsd = round(acc.service.costUsd + TEMPLATE_CATEGORIES.reduce((sum, c) => sum + acc.templates[c].costUsd, 0))
    return acc
  })
  return { accounts, totalUsd: round(accounts.reduce((sum, a) => sum + a.totalUsd, 0)) }
}

const MESSAGE_SELECT = {
  status: true, viaTemplate: true, templateCategory: true, senderType: true, createdAt: true,
  conversation: { select: { accountId: true, attributionSource: true, attributedAt: true } },
}

/**
 * Estimación de un workspace en un mes YYYY-MM: de una sola cuenta
 * (`accountId`), de los números de un ámbito (`projectId`: null = Ventas, ver
 * lib/whatsappScope.js) o, sin ninguno de los dos, de todo el workspace.
 */
async function estimateMetaCost(workspaceId, month, { accountId = null, projectId } = {}) {
  const { start, end } = monthRange(month)
  const conversationFilter = accountId
    ? { conversation: { accountId } }
    : projectId !== undefined ? { conversation: { account: { projectId } } } : {}
  const [messages, { rates, ratesDate, configured }] = await Promise.all([
    prisma.whatsappMessage.findMany({
      where: {
        workspaceId, direction: 'out', createdAt: { gte: start, lte: end },
        ...conversationFilter,
      },
      select: MESSAGE_SELECT,
    }),
    getMetaRates(),
  ])
  return { month, rates, ratesDate, ratesConfigured: configured, freeServiceMessages: FREE_SERVICE_MESSAGES_PER_MONTH, ...estimateFromMessages(messages, rates) }
}

/** Lo mismo para todos los workspaces (SuperAdmin), agrupado por workspace. */
async function estimateAllMetaCost(month) {
  const { start, end } = monthRange(month)
  const [messages, { rates, ratesDate, configured }] = await Promise.all([
    prisma.whatsappMessage.findMany({
      where: { direction: 'out', createdAt: { gte: start, lte: end } },
      select: { ...MESSAGE_SELECT, workspaceId: true },
    }),
    getMetaRates(),
  ])
  const byWorkspace = new Map()
  for (const m of messages) {
    if (!byWorkspace.has(m.workspaceId)) byWorkspace.set(m.workspaceId, [])
    byWorkspace.get(m.workspaceId).push(m)
  }
  const workspaces = new Map([...byWorkspace].map(([wid, msgs]) => [wid, estimateFromMessages(msgs, rates)]))
  return { month, rates, ratesDate, ratesConfigured: configured, workspaces }
}

module.exports = {
  estimateFromMessages, estimateMetaCost, estimateAllMetaCost, getMetaRates,
  FREE_SERVICE_MESSAGES_PER_MONTH, CTWA_FREE_WINDOW_MS, TEMPLATE_CATEGORIES,
}
