const prisma = require('../lib/prisma')
const {
  generateCode, extractRefCode, resolveAttribution, canOverwrite,
} = require('../lib/whatsappAttribution')

const DEFAULT_CLICK_MESSAGE = 'Hola! Quería hacer una consulta.'
const MAX_CODE_ATTEMPTS = 6
const MAX_MESSAGE = 500

/**
 * Número al que redirige el link de seguimiento: el configurado a mano o, si no
 * hay, el número visible de la cuenta. Solo dígitos (wa.me no acepta "+" ni espacios).
 */
function clickToChatPhone(account) {
  const raw = account?.clickToChatPhone || account?.displayPhoneNumber || ''
  const digits = String(raw).replace(/\D/g, '')
  return digits.length >= 8 ? digits : null
}

function clickToChatMessage(account) {
  return (account?.clickToChatMessage || '').trim() || DEFAULT_CLICK_MESSAGE
}

/**
 * `https://wa.me/<número>?text=<mensaje> (ref: CÓDIGO)`. `overrideMessage` es el
 * texto que traía el botón original del sitio (el snippet lo pasa como `msg`),
 * para no perder un mensaje distinto por página. Sin código (bot/crawler) va
 * sin "(ref: …)".
 */
function buildWhatsappUrl(account, code, overrideMessage) {
  const phone = clickToChatPhone(account)
  if (!phone) return null
  const base = (overrideMessage && String(overrideMessage).trim().slice(0, MAX_MESSAGE)) || clickToChatMessage(account)
  const text = code ? `${base} (ref: ${code})` : base
  return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`
}

/**
 * Guarda el clic con un código corto único por workspace. Reintenta ante una
 * colisión del @@unique([workspaceId, code]) — con 31^5 (~28 M) combinaciones
 * es rarísimo, pero el reintento es más barato que un código más largo que el
 * contacto tiene que mandar en su mensaje.
 */
async function recordClick({ workspaceId, params, userAgent }) {
  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
    const code = generateCode()
    try {
      return await prisma.whatsappClick.create({
        data: { workspaceId, code, ...params, userAgent: userAgent ? String(userAgent).slice(0, 500) : null },
      })
    } catch (err) {
      if (err.code !== 'P2002') throw err
    }
  }
  throw new Error('No se pudo generar un código de clic único')
}

/**
 * Atribuye la conversación a partir de un mensaje entrante. La llama el webhook
 * después de guardar el mensaje. Best-effort: nunca rompe el procesamiento.
 *
 * - Conversación NUEVA (este es su primer mensaje): referral → meta_ads; código
 *   válido → origen del clic; si no, directo_desconocido.
 * - Conversación existente: solo si este mensaje trae una señal real (referral o
 *   código) y la atribución actual se puede pisar (ver canOverwrite). Una charla
 *   anterior a esta feature no pasa a "directo_desconocido" porque sí.
 */
async function attributeInboundMessage({ workspaceId, conversation, isNew, event }) {
  try {
    if (!canOverwrite(conversation)) return null

    const code = extractRefCode(event.text) || extractRefCode(event.mediaCaption)
    const click = code
      ? await prisma.whatsappClick.findUnique({ where: { workspaceId_code: { workspaceId, code } } })
      : null

    const attribution = resolveAttribution({ referral: event.referral, click, allowFallback: isNew })
    if (!attribution) return null
    // No degradar: una conversación ya atribuida no vuelve a directo_desconocido.
    if (attribution.origin === 'directo_desconocido' && conversation.attributionOrigin) return null

    const data = {
      attributionOrigin: attribution.origin,
      attributionSource: attribution.source,
      attributionDetail: attribution.detail ?? undefined,
      attributionClickId: attribution.clickId,
      attributedAt: new Date(),
    }
    // updateMany condicionado: si alguien la corrigió a mano mientras tanto, no se pisa.
    await prisma.whatsappConversation.updateMany({
      where: { id: conversation.id, attributionManual: false },
      data,
    })
    return attribution
  } catch (err) {
    console.error('[WhatsApp Attribution] Error atribuyendo la conversación:', err.message)
    return null
  }
}

/**
 * Atribución a copiar a un lead que se crea para este contacto: la de su
 * conversación de WhatsApp, si tiene una con origen. `{ origin, originDetail }` o null.
 */
async function attributionForContact(workspaceId, contactId, db = prisma) {
  if (!contactId) return null
  const conversation = await db.whatsappConversation.findFirst({
    where: { workspaceId, contactId: Number(contactId), attributionOrigin: { not: null } },
    orderBy: { createdAt: 'asc' },
    select: { attributionOrigin: true, attributionDetail: true },
  })
  return attributionFromConversation(conversation)
}

function attributionFromConversation(conversation) {
  if (!conversation?.attributionOrigin) return null
  return { origin: conversation.attributionOrigin, originDetail: conversation.attributionDetail ?? null }
}

module.exports = {
  DEFAULT_CLICK_MESSAGE,
  clickToChatPhone,
  clickToChatMessage,
  buildWhatsappUrl,
  recordClick,
  attributeInboundMessage,
  attributionForContact,
  attributionFromConversation,
}
