const prisma = require('../lib/prisma')
const { stripRefCode } = require('../lib/whatsappAttribution')
const { createMessage } = require('../lib/claude')
const { getProvider, decryptAccount } = require('../lib/whatsappProvider')
const { emitTo } = require('../lib/socket')
const { isSalesScope, findBotConfig, isScopeActive } = require('../lib/whatsappScope')
const { ACTIVE_LEAD_STATUS_KEYS } = require('../lib/salesCatalog')
const { logLeadEvent } = require('../controllers/ventas/_shared')
const { buildKnowledgeBlock } = require('./whatsappBotDocument.service')
const { notifyWhatsappConversation } = require('./whatsappNotify.service')
const { botRequest, isBotModel, DEFAULT_BOT_MODEL, usageTokens, costUsd } = require('../lib/aiModels')
const rules = require('./whatsappBotRules.service')

const HISTORY_LIMIT = 20 // últimos N mensajes como contexto — alcanza para una charla comercial sin inflar el prompt

const DEFAULT_PROMPT = 'Sos un asistente comercial que responde por WhatsApp en nombre del equipo. Respondé de forma breve, cordial y directa, como en una charla real de WhatsApp (no un email). Si no sabés algo con certeza, decilo en vez de inventar.'
const DEFAULT_HANDOFF_MESSAGE = 'Ya te va a estar contactando alguien de nuestro equipo 👋'

// Instrucción de confianza/escalamiento — SIEMPRE presente (no depende de que el
// admin haya cargado blockedWords/escalationWords). Es lo que evita que el bot
// "invente" cuando no sabe: en vez de una respuesta arriesgada, pide escalate:true
// y un aviso neutro; maybeRespondWithBot hace el resto (handoff + notificación).
const CONFIDENCE_INSTRUCTIONS = 'Si no estás seguro de la respuesta, si te piden algo que no podés resolver vos, o el cliente pide hablar con una persona, respondé con "escalate": true, "escalateReason" con el motivo breve, y un "reply" corto avisando que en un momento lo contacta el equipo — nunca inventes una respuesta de la que no estés seguro.'

// Vacío/"null" en texto (Claude a veces devuelve el string "null" en vez del
// JSON null) → tratarlo como ausente, para no escribir basura en la ficha.
function cleanInsightValue(v) {
  if (v == null) return null
  const s = String(v).trim()
  if (!s || /^(null|n\/a|ninguno|no aplica)$/i.test(s)) return null
  return s
}

/**
 * Busca si `text` contiene alguna de `words` (case-insensitive, substring —
 * simple y predecible, sin límites de palabra: "cancelar" matchea también
 * "cancelaría"). Devuelve la palabra que matcheó (tal cual la cargó el admin,
 * para mostrarla en el motivo) o null. Exportada para tests unitarios.
 */
function findMatch(text, words) {
  if (!text || !Array.isArray(words) || words.length === 0) return null
  const lower = text.toLowerCase()
  for (const w of words) {
    const word = String(w || '').trim().toLowerCase()
    if (word && lower.includes(word)) return w
  }
  return null
}

/** Bloque de reglas obligatorias inyectado en el system prompt — doble capa
 * junto con la verificación programática de `findMatch` en generateBotReply
 * (una instrucción sola no garantiza que el modelo la respete siempre). */
function buildSecurityBlock(blockedWords, escalationWords) {
  const blocked = Array.isArray(blockedWords) ? blockedWords.filter(Boolean) : []
  const escalation = Array.isArray(escalationWords) ? escalationWords.filter(Boolean) : []
  if (blocked.length === 0 && escalation.length === 0) return ''
  const lines = []
  if (blocked.length) lines.push(`- Nunca menciones ni uses estas palabras/frases en tu respuesta: ${blocked.join(', ')}.`)
  if (escalation.length) lines.push(`- Si el cliente menciona algo relacionado con: ${escalation.join(', ')}, no intentes resolverlo vos: respondé con "escalate": true.`)
  return `\n\nReglas obligatorias:\n${lines.join('\n')}`
}

/**
 * Ejemplos few-shot curados por el admin (`WhatsappBotConfig.examples`, array
 * `{question, answer}`) — se inyectan como texto en el system prompt (bloque
 * estático, cacheable), NO como turnos reales de conversación: el modelo
 * espera devolver el JSON envelope completo en cada respuesta, y meterlos como
 * mensajes user/assistant reales rompería ese contrato (el "assistant" de
 * ejemplo no tendría el shape {reply, escalate, ...}). Guían estilo/precisión
 * sin ser una respuesta literal a copiar.
 */
function buildExamplesBlock(examples) {
  const valid = Array.isArray(examples)
    ? examples.filter(e => e?.question?.trim() && e?.answer?.trim())
    : []
  if (valid.length === 0) return ''
  const lines = valid.map(e => `Cliente: ${e.question.trim()}\nVos responderías: ${e.answer.trim()}`).join('\n\n')
  return `\n\nEjemplos de cómo responder (seguí este estilo/tono, no los copies literal si no aplican a la pregunta real):\n${lines}`
}

async function buildServicesBlock(workspaceId) {
  const services = await prisma.service.findMany({
    where: { workspaceId, active: true },
    select: { name: true, description: true },
  })
  return services.length
    ? `\n\nServicios de la agencia:\n${services.map(s => `- ${s.name}${s.description ? `: ${s.description}` : ''}`).join('\n')}`
    : ''
}

// El "(ref: XXXXX)" del link de seguimiento (atribución del origen) se saca: es
// interno, el bot no tiene que comentarlo ni pedir explicaciones por él.
function buildTranscript(history) {
  return history
    .map(m => `${m.direction === 'in' ? 'Cliente' : (m.senderType === 'bot' ? 'Asistente' : 'Equipo')}: ${m.reactionEmoji ? `(reaccionó con ${m.reactionEmoji})` : ((m.direction === 'in' ? stripRefCode(m.content) : m.content) || '[adjunto]')}`)
    .join('\n')
}

// Qué va en cada campo de la respuesta. El formato lo garantiza la salida
// estructurada (REPLY_SCHEMA): esto explica el contenido, no la sintaxis.
const JSON_INSTRUCTIONS = `Tu respuesta tiene estos campos:
- "reply": tu respuesta como Asistente al último mensaje del Cliente, lista para mandar tal cual por WhatsApp.
- "escalate": true o false — ver instrucciones de confianza y reglas obligatorias más arriba.
- "escalateReason": motivo breve si escalate es true, o null.
- "insights": lo que aprendiste en ESTE mensaje, cada dato o null:
  - "industry": rubro/industria de la empresa si se mencionó en ESTE mensaje.
  - "website": sitio web si lo mencionó en ESTE mensaje.
  - "contactEmail": email si lo mencionó en ESTE mensaje.
  - "summary": una frase breve con lo más relevante que aprendiste en ESTE mensaje sobre el negocio/necesidad/situación del cliente, para que lo vea el equipo comercial, o null si no hay nada nuevo o relevante.`

const NULLABLE_STRING = { anyOf: [{ type: 'string' }, { type: 'null' }] }
const REPLY_SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string' },
    escalate: { type: 'boolean' },
    escalateReason: NULLABLE_STRING,
    insights: {
      type: 'object',
      properties: { industry: NULLABLE_STRING, website: NULLABLE_STRING, contactEmail: NULLABLE_STRING, summary: NULLABLE_STRING },
      required: ['industry', 'website', 'contactEmail', 'summary'],
      additionalProperties: false,
    },
  },
  required: ['reply', 'escalate', 'escalateReason', 'insights'],
  additionalProperties: false,
}
const REPLY_FORMAT = { type: 'json_schema', schema: REPLY_SCHEMA }

/** Acumulador del consumo de una respuesta (puede llevar más de una llamada). */
function newSpend() {
  return { calls: 0, model: null, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 }
}

function addSpend(spend, msg) {
  if (!spend) return
  const tokens = usageTokens(msg.usage || {})
  spend.calls++
  spend.model = msg.model || spend.model
  for (const k of Object.keys(tokens)) spend[k] += tokens[k]
  spend.costUsd += costUsd(msg.model, tokens) || 0
}

/**
 * Una respuesta del modelo. Devuelve
 *  - `{ replyText, insights, escalate, escalateReason, raw }` si salió bien;
 *  - `{ refused: true, category }` si el modelo se negó a responder;
 *  - `{ incomplete: true }` si salió cortada (`max_tokens`) o fuera del formato
 *    dos veces seguidas: una respuesta a medias no se manda nunca;
 *  - null si la llamada falló (red, presupuesto agotado).
 * Un corte por `max_tokens` se reintenta una vez con el doble de margen (el
 * pensamiento de Sonnet/Opus consume `max_tokens`); un JSON fuera del formato,
 * una vez igual.
 */
async function callClaude({ workspaceId, projectId = null, system, messages, model = DEFAULT_BOT_MODEL, source = 'whatsapp_bot', spend = null }) {
  try {
    let maxTokens
    for (let attempt = 0; attempt < 2; attempt++) {
      const { params, requestOptions } = botRequest(model, { system, messages, format: REPLY_FORMAT }, { maxTokens })
      // El consumo se imputa al ámbito (AiTokenLog.projectId): el tope y el
      // consumo del mes de cada bot se cuentan por separado.
      const msg = await createMessage(params, { workspaceId, projectId, source, enforceBudget: true, requestOptions })
      addSpend(spend, msg)

      if (msg.stop_reason === 'refusal') {
        return { refused: true, category: msg.stop_details?.category ?? null }
      }
      if (msg.stop_reason === 'max_tokens') {
        maxTokens = params.max_tokens * 2
        continue
      }
      // 'schema_enforcement_failed' (Sonnet/Opus 5.6) o un JSON que no parsea: otro intento.
      const text = msg.content.find(b => b.type === 'text')?.text?.trim()
      if (!text || msg.stop_reason === 'schema_enforcement_failed') continue
      let parsed
      try { parsed = JSON.parse(text) } catch { continue }
      const replyText = typeof parsed.reply === 'string' ? parsed.reply.trim() : ''
      if (!replyText) continue
      return {
        replyText,
        insights: parsed.insights || null,
        escalate: Boolean(parsed.escalate),
        escalateReason: parsed.escalateReason || null,
        raw: text,
      }
    }
    return { incomplete: true }
  } catch (err) {
    console.error('[WhatsApp Bot] Error generando respuesta con Claude:', err.message)
    return null
  }
}

/** El modelo no dio una respuesta usable: aviso neutro y a un humano. */
function handoffFor(config, call) {
  return {
    replyText: config.handoffMessage?.trim() || DEFAULT_HANDOFF_MESSAGE,
    insights: null,
    escalate: true,
    escalateReason: call.refused
      ? `El modelo no quiso responder este mensaje${call.category ? ` (${call.category})` : ''}`
      : 'La respuesta del modelo salió incompleta',
    escalateTrigger: call.refused ? 'refusal' : 'incomplete',
  }
}

/**
 * Arma el prompt (system + mensaje con el historial) y llama a Claude,
 * devolviendo `{ replyText, insights, escalate, escalateReason }` — función
 * PURA respecto a WhatsApp/DB de conversación (no manda nada, no persiste
 * nada), reusada tanto por el flujo real (`maybeRespondWithBot`) como por el
 * playground de prueba (`POST /api/whatsapp/bot/test`).
 *
 * Dos capas de seguridad antes de confiar en la respuesta:
 *  1. `escalationWords` del CLIENTE se chequean ANTES de llamar a Claude — si
 *     matchea, ni se gasta el call, handoff directo con el aviso neutro.
 *  2. `blockedWords` en la RESPUESTA generada se chequean después — si
 *     matchea, se reintenta una vez pidiendo reformular; si el reintento
 *     también falla (o la llamada de reintento falla), handoff.
 */
async function generateBotReply({ workspaceId, projectId = null, config, transcript, contact, lastClientMessage, conversationNote = null, source = 'whatsapp_bot' }) {
  const spend = newSpend()
  const withSpend = (result) => (result ? { ...result, usage: spend } : result)

  const escalationMatch = findMatch(lastClientMessage, config.escalationWords)
  if (escalationMatch) {
    return withSpend({
      replyText: config.handoffMessage?.trim() || DEFAULT_HANDOFF_MESSAGE,
      insights: null,
      escalate: true,
      escalateReason: `El cliente mencionó "${escalationMatch}"`,
      escalateTrigger: 'escalation_word',
    })
  }
  const model = isBotModel(config.model) ? config.model : DEFAULT_BOT_MODEL
  const call = (msgs) => callClaude({ workspaceId, projectId, system, messages: msgs, model, source, spend })

  let contextLine = ''
  if (contact) {
    const company = contact.companyId
      ? await prisma.company.findUnique({ where: { id: contact.companyId }, select: { name: true } })
      : null
    contextLine = `Contexto: estás hablando con ${contact.name}${company?.name ? ` de ${company.name}` : ''}.`
  }

  // El catálogo de servicios es el de la agencia: solo lo ofrece el bot de Ventas.
  // El de un proyecto habla por el cliente, con su propia base de conocimiento.
  const servicesBlock = isSalesScope(projectId) ? await buildServicesBlock(workspaceId) : ''
  const knowledgeBlock = await buildKnowledgeBlock(workspaceId, projectId)
  const securityBlock = buildSecurityBlock(config.blockedWords, config.escalationWords)
  const examplesBlock = buildExamplesBlock(config.examples)
  // Bloque ESTÁTICO (idéntico entre mensajes de cualquier conversación del mismo
  // workspace dentro de la ventana de cache) — cache_control ephemeral evita
  // repagar el precio completo de knowledgeBlock/servicesBlock en cada mensaje
  // entrante. `contextLine` (el contacto puntual) va aparte, sin cache.
  const staticSystem = (config.prompt?.trim() || DEFAULT_PROMPT) + '\n\n' + CONFIDENCE_INSTRUCTIONS + securityBlock + examplesBlock + servicesBlock + knowledgeBlock
  const system = [{ type: 'text', text: staticSystem, cache_control: { type: 'ephemeral' } }]
  // La indicación que dejó el equipo al devolverle la conversación al bot
  // (WhatsappConversation.botNote): es de esta charla, así que va fuera de caché.
  const note = conversationNote?.trim()
  const dynamic = [contextLine, note ? `Indicación del equipo para esta conversación (seguila si no contradice tus reglas): ${note}` : ''].filter(Boolean).join('\n')
  if (dynamic) system.push({ type: 'text', text: dynamic })

  const userContent = `Historial de la conversación de WhatsApp (más reciente al final):\n\n${transcript}\n\n${JSON_INSTRUCTIONS}`
  const messages = [{ role: 'user', content: userContent }]

  let result = await call(messages)
  if (!result) return null
  if (result.refused || result.incomplete) return withSpend(handoffFor(config, result))

  const blockedMatch = findMatch(result.replyText, config.blockedWords)
  if (blockedMatch) {
    messages.push({ role: 'assistant', content: result.raw })
    messages.push({ role: 'user', content: `Tu respuesta anterior mencionó "${blockedMatch}", que está prohibida. Reformulá tu respuesta (mismos campos) sin usarla ni sinónimos directos.` })
    const retry = await call(messages)
    if (retry?.replyText && !findMatch(retry.replyText, config.blockedWords)) {
      result = retry
    } else {
      return withSpend({
        replyText: config.handoffMessage?.trim() || DEFAULT_HANDOFF_MESSAGE,
        insights: null,
        escalate: true,
        escalateReason: `La respuesta generada mencionaba una palabra prohibida ("${blockedMatch}") incluso después de reintentar`,
        escalateTrigger: 'blocked_word',
      })
    }
  }

  // `result.escalate` acá viene del propio JSON de Claude (baja confianza,
  // ver CONFIDENCE_INSTRUCTIONS) — a diferencia de los dos casos de arriba,
  // que fuerza el código sin pedirle nada al modelo.
  if (result.escalate) result.escalateTrigger = 'confidence'
  const { raw, ...clean } = result
  return withSpend(clean)
}

// Nombre legible de cada campo autocompletable, para el log del timeline.
const FIELD_LABELS = { industry: 'rubro', website: 'sitio web', email: 'email' }

// Suma `field` a un array de nombres de campo sin duplicar (botFilledFields).
function addBotField(current, field) {
  const set = new Set(Array.isArray(current) ? current : [])
  set.add(field)
  return [...set]
}

/**
 * Aplica lo que el bot detectó en ESTE mensaje a la ficha del lead (pedido
 * explícito: "que el bot me actualice la ficha si capta algo relevante").
 * Regla de seguridad: solo completa campos vacíos, nunca pisa un dato que ya
 * cargó una persona — un dato mal inferido por la IA no debe silenciosamente
 * reemplazar uno correcto. `estimatedValue`/presupuesto queda deliberadamente
 * afuera de esto (campo de plata, mejor que lo cargue un humano a partir del
 * summary) — solo se auto-completan industry/website/email. El `summary`
 * siempre es no-destructivo: es una entrada nueva en el timeline, no pisa nada.
 *
 * Cada campo completado se marca en `Company.botFilledFields`/
 * `Contact.botFilledFields` (JSON array de nombres) para que el frontend
 * pueda mostrar un badge "🤖 agregado por el bot" junto al dato en LeadDetail
 * — se limpia cuando un humano edita ese campo a mano (ver updateCompany/
 * updateContact). Además queda una entrada explícita en el timeline con qué
 * campo se completó y con qué valor, separada del `summary` general.
 *
 * Best-effort: nunca debe romper el flujo del bot si falla.
 */
async function applyLeadInsights({ insights, contact, leadId, workspaceId }) {
  if (!insights || !contact) return
  try {
    const filledLabels = []

    const industry = cleanInsightValue(insights.industry)
    const website = cleanInsightValue(insights.website)
    if (contact.companyId && (industry || website)) {
      const company = await prisma.company.findUnique({ where: { id: contact.companyId }, select: { industry: true, website: true, botFilledFields: true } })
      if (company) {
        const data = {}
        let botFields = Array.isArray(company.botFilledFields) ? company.botFilledFields : []
        if (industry && !company.industry) {
          data.industry = industry.slice(0, 200)
          botFields = addBotField(botFields, 'industry')
          filledLabels.push(`${FIELD_LABELS.industry} → ${data.industry}`)
        }
        if (website && !company.website) {
          data.website = website.slice(0, 300)
          botFields = addBotField(botFields, 'website')
          filledLabels.push(`${FIELD_LABELS.website} → ${data.website}`)
        }
        if (Object.keys(data).length > 0) {
          data.botFilledFields = botFields
          await prisma.company.update({ where: { id: contact.companyId }, data })
        }
      }
    }

    const contactEmail = cleanInsightValue(insights.contactEmail)
    if (contactEmail && !contact.email) {
      const email = contactEmail.slice(0, 200)
      const botFields = addBotField(contact.botFilledFields, 'email')
      await prisma.contact.update({ where: { id: contact.id }, data: { email, botFilledFields: botFields } })
      filledLabels.push(`${FIELD_LABELS.email} → ${email}`)
    }

    if (filledLabels.length > 0 && leadId) {
      await logLeadEvent({
        workspaceId, leadId, userId: null, type: 'whatsapp_insight',
        content: `completó automáticamente por WhatsApp: ${filledLabels.join(', ')}`,
      })
    }

    const summary = cleanInsightValue(insights.summary)
    if (summary && leadId) {
      await logLeadEvent({
        workspaceId, leadId, userId: null, type: 'whatsapp_insight',
        content: `detectó por WhatsApp: ${summary.slice(0, 200)}`,
      })
    }
  } catch (err) {
    console.error('[WhatsApp Bot] Error aplicando insights al lead:', err.message)
  }
}

/**
 * En un proyecto no hay lead ni contacto del CRM: lo que el bot detectó (rubro,
 * web, email, resumen) queda en la conversación (`botInsights`). Mismo criterio
 * que applyLeadInsights: un dato ya guardado no se pisa; el resumen sí, porque
 * es el último estado de la charla. Best-effort.
 */
async function saveConversationInsights({ conversationId, insights }) {
  if (!insights) return
  try {
    const found = {
      industry: cleanInsightValue(insights.industry)?.slice(0, 200),
      website: cleanInsightValue(insights.website)?.slice(0, 300),
      contactEmail: cleanInsightValue(insights.contactEmail)?.slice(0, 200),
      summary: cleanInsightValue(insights.summary)?.slice(0, 500),
    }
    if (!Object.values(found).some(Boolean)) return
    const current = await prisma.whatsappConversation.findUnique({ where: { id: conversationId }, select: { botInsights: true } })
    const saved = current?.botInsights && typeof current.botInsights === 'object' ? current.botInsights : {}
    const next = { ...saved }
    for (const key of ['industry', 'website', 'contactEmail']) if (found[key] && !saved[key]) next[key] = found[key]
    if (found.summary) next.summary = found.summary
    next.updatedAt = new Date().toISOString()
    await prisma.whatsappConversation.update({ where: { id: conversationId }, data: { botInsights: next } })
  } catch (err) {
    console.error('[WhatsApp Bot] Error guardando lo que detectó el bot en la conversación:', err.message)
  }
}

/**
 * Avisa que el bot pasó la conversación a un humano (baja confianza o
 * escalationWords) — mismo aviso que un mensaje entrante (WHATSAPP_MESSAGE, ver
 * services/whatsappNotify.service.js): al responsable si lo hay, si no a todo
 * Ventas, y reemplaza el aviso sin leer de ese chat en vez de sumar otro.
 * Best-effort: nunca debe romper el flujo del bot.
 */
async function notifyEscalation({ workspaceId, projectId = null, contact, conversation, reason }) {
  try {
    const lead = contact && isSalesScope(projectId)
      ? await prisma.lead.findFirst({
          where: { workspaceId, primaryContactId: contact.id, status: { in: ACTIVE_LEAD_STATUS_KEYS } },
          select: { id: true, ownerId: true },
        })
      : null
    const contactLabel = contact?.name || conversation.contactName || conversation.phoneE164
    await notifyWhatsappConversation({
      workspaceId, projectId, conversation, lead,
      message: `El bot pasó a un humano la conversación con ${contactLabel}: ${reason || 'necesita atención'}`,
    })
  } catch (err) {
    console.error('[WhatsApp Bot] Error notificando escalamiento:', err.message)
  }
}

// true si alguien del equipo ya mandó un mensaje en esta conversación: desde la
// app (`user`, incluidos los agentes), desde el celular (`app_echo`) o desde el
// portal del cliente (`client`). Ni el bot
// ni el motor de reglas (`system`) cuentan. Si la conversación se le devolvió
// al bot (`botDelegatedAt`), solo cuenta lo posterior: lo anterior ya lo vio
// quien se la delegó.
async function humanAlreadyReplied(conversationId, since = null) {
  const count = await prisma.whatsappMessage.count({
    where: {
      conversationId, senderType: { in: ['user', 'app_echo', 'client'] }, reactionEmoji: null,
      ...(since ? { createdAt: { gt: since } } : {}),
    },
  })
  return count > 0
}

/**
 * Manda un texto del bot por la API y lo deja registrado (mensaje, última
 * actividad y tiempo real). Devuelve el mensaje, o null si el proveedor falló.
 */
async function sendBotText({ account, conversationId, phoneE164, text }) {
  const provider = getProvider(account.provider)
  const decrypted = decryptAccount(account)
  let waMessageId
  try {
    ;({ waMessageId } = await provider.sendSessionMessage({ account: decrypted, to: phoneE164, text }))
  } catch (err) {
    // Mismo criterio que sendMessage/sendMedia en whatsapp.controller.js: el
    // mensaje crudo de axios ("Request failed with status code 400") no dice
    // nada — el detalle real que devuelve Chakra es lo único que sirve para
    // diagnosticar sin adivinar.
    const detail = err.response?.data ? JSON.stringify(err.response.data).slice(0, 500) : err.message
    console.error('[WhatsApp Bot] Error enviando respuesta vía', account.provider, ':', detail, '| texto:', text)
    return null
  }

  const message = await prisma.whatsappMessage.create({
    data: {
      workspaceId: account.workspaceId,
      conversationId,
      direction: 'out',
      content: text,
      waMessageId: waMessageId || `local-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      senderType: 'bot',
      status: 'sent',
    },
  })
  await prisma.whatsappConversation.update({ where: { id: conversationId }, data: { lastMessageAt: new Date() } })
  emitTo(`workspace:${account.workspaceId}`, 'whatsapp:message', { conversationId, projectId: account.projectId ?? null, messageId: message.id })
  return message
}

/**
 * Genera y manda la respuesta del bot a un mensaje entrante, si corresponde.
 * Se llama fire-and-forget desde el webhook (setImmediate) — nunca debe romper
 * el procesamiento del mensaje entrante, que ya se guardó antes de esta llamada.
 *
 * Condiciones para responder (todas):
 *  - El bot del ámbito (Ventas o el proyecto de la cuenta) tiene
 *    WhatsappBotConfig.enabled = true (interruptor maestro).
 *  - La conversación puntual no fue tomada por un humano (botEnabled = true).
 *  - Si WhatsappBotConfig.onlyNewConversations = true, nadie del equipo
 *    (desde la app o desde el celular, ver humanAlreadyReplied) mandó un
 *    mensaje en esa conversación desde que se le devolvió al bot —
 *    los mensajes del bot mismo NO cuentan, así puede seguir respondiendo
 *    tantas idas y vueltas como haga falta mientras nadie del equipo
 *    intervino (se re-evalúa en cada mensaje entrante, no hace falta apagar
 *    botEnabled a mano).
 *  - El gasto de IA del mes no llegó al tope del bot (monthlyCostCapUsd).
 *  - Hay presupuesto de tokens de IA disponible (createMessage lo valida y
 *    lanza si no — se captura acá, el bot simplemente no responde ese mensaje).
 * El horario NO se mira acá: lo resuelven quienes la llaman
 * (handleInboundForBot, runDueBotReplies); "responder ahora" al devolverle la
 * conversación al bot es un pedido explícito de una persona y lo saltea.
 *
 * Si `generateBotReply` devuelve `escalate:true` (baja confianza del modelo,
 * escalationWords del cliente, o blockedWords persistentes en la respuesta),
 * se manda igual el aviso neutro pero además se apaga `botEnabled` de la
 * conversación (mismo campo que "Tomar el control" manual) y se notifica al
 * responsable — el bot deja de responder ahí hasta que alguien lo reactive.
 */
async function maybeRespondWithBot({ account, conversation, contact }) {
  const projectId = account.projectId ?? null
  const config = await findBotConfig(account.workspaceId, projectId)
  if (!config?.enabled) return

  const fresh = await prisma.whatsappConversation.findUnique({
    where: { id: conversation.id },
    select: { botEnabled: true, phoneE164: true, assignedToId: true, isBlocked: true, botDelegatedAt: true, botNote: true, botReplyDueAt: true },
  })
  // isBlocked ya implica botEnabled=false (ver toggleBlock), pero se chequea
  // explícito acá como segunda capa — no depender de que nadie haya tocado
  // ese campo después de bloquear la conversación.
  if (!fresh?.botEnabled || fresh.isBlocked) return

  if (config.onlyNewConversations && await humanAlreadyReplied(conversation.id, fresh.botDelegatedAt)) return

  // Tope mensual en USD: llegado, el bot no responde (los mensajes quedan para
  // el equipo, que igual recibe el aviso de cada mensaje entrante) y se avisa
  // una vez por mes.
  const cap = await rules.capStatus(config, account.workspaceId, { projectId })
  if (cap.reached) {
    await rules.notifyCapReached({ workspaceId: account.workspaceId, projectId, configId: config.id, capUsd: cap.capUsd, month: cap.month })
    return
  }

  const history = await prisma.whatsappMessage.findMany({
    where: { conversationId: conversation.id },
    orderBy: { id: 'desc' },
    take: HISTORY_LIMIT,
    select: { direction: true, content: true, senderType: true, reactionEmoji: true },
  })
  history.reverse()
  if (history.length === 0) return

  const transcript = buildTranscript(history)
  const lastClientMessage = [...history].reverse().find(m => m.direction === 'in')?.content || ''

  const result = await generateBotReply({ workspaceId: account.workspaceId, projectId, config, transcript, contact, lastClientMessage, conversationNote: fresh.botNote })
  if (!result?.replyText) return

  // Re-chequeo justo antes de mandar (la generación tarda unos segundos) —
  // evita el doble mensaje si un humano respondió o tomó el control mientras
  // se generaba esta respuesta.
  const stillHandled = await prisma.whatsappConversation.findUnique({ where: { id: conversation.id }, select: { botEnabled: true } })
  if (!stillHandled?.botEnabled) return
  if (config.onlyNewConversations && await humanAlreadyReplied(conversation.id, fresh.botDelegatedAt)) return

  const message = await sendBotText({ account, conversationId: conversation.id, phoneE164: fresh.phoneE164, text: result.replyText })
  if (!message) return

  // Si había una respuesta agendada (fuera de horario, o esperando a un agente)
  // y esta ya la cubre —p. ej. "responder ahora" al devolvérsela—, se cancela.
  // Solo si sigue siendo la misma: un mensaje nuevo que llegó mientras se
  // generaba esta respuesta la corrió y merece la suya.
  if (fresh.botReplyDueAt) {
    await prisma.whatsappConversation.updateMany({
      where: { id: conversation.id, botReplyDueAt: fresh.botReplyDueAt },
      data: { botReplyDueAt: null },
    })
  }

  if (result.escalate) {
    await prisma.whatsappConversation.update({ where: { id: conversation.id }, data: { botEnabled: false, botStoppedReason: 'escalation', botNote: null } })
    emitTo(`workspace:${account.workspaceId}`, 'whatsapp:bot', { conversationId: conversation.id, projectId, botEnabled: false, agentControl: null, agentControlName: null, botStoppedReason: 'escalation', botNote: null })
    await notifyEscalation({ workspaceId: account.workspaceId, projectId, contact, conversation: { ...fresh, id: conversation.id, contactName: conversation.contactName }, reason: result.escalateReason })
    // Log independiente de si hay Lead asociado — fuente de verdad del panel
    // de calidad (revisar casos reales de escalamiento, no solo lo que quedó
    // en el timeline de un lead puntual). Best-effort: no debe romper el flujo.
    await prisma.whatsappBotEscalation.create({
      data: {
        workspaceId: account.workspaceId,
        projectId,
        conversationId: conversation.id,
        trigger: result.escalateTrigger || 'confidence',
        reason: result.escalateReason || null,
        clientMessage: lastClientMessage?.slice(0, 2000) || null,
      },
    }).catch(err => console.error('[WhatsApp Bot] Error logueando escalamiento:', err.message))
  }

  // Lo que aprendió el bot: en Ventas, a la ficha del lead; en un proyecto, a la conversación.
  if (!isSalesScope(projectId)) {
    await saveConversationInsights({ conversationId: conversation.id, insights: result.insights })
  } else if (contact) {
    const lead = await prisma.lead.findFirst({
      where: { workspaceId: account.workspaceId, primaryContactId: contact.id, status: { in: ACTIVE_LEAD_STATUS_KEYS } },
      select: { id: true },
    })
    if (lead) {
      await logLeadEvent({
        workspaceId: account.workspaceId, leadId: lead.id, userId: null, type: 'whatsapp_message',
        content: `el bot respondió por WhatsApp: "${result.replyText.slice(0, 120)}"`,
      })
      if (result.escalate) {
        await logLeadEvent({
          workspaceId: account.workspaceId, leadId: lead.id, userId: null, type: 'whatsapp_insight',
          content: `el bot pasó la conversación a un humano: ${result.escalateReason || 'sin motivo detallado'}`,
        })
      }
      await applyLeadInsights({ insights: result.insights, contact, leadId: lead.id, workspaceId: account.workspaceId })
    }
  }
}

const ESCALATIONS_PAGE_SIZE = 50

/**
 * Panel de calidad: últimos casos donde el bot pasó una conversación a un
 * humano, con datos del contacto para identificar de qué charla se trata sin
 * tener que ir a buscarla. No pagina de verdad (alcanza con "los últimos N"
 * para revisar patrones recientes) — si hiciera falta historial completo más
 * adelante, se le suma cursor/skip.
 */
async function listEscalations(workspaceId, projectId = null) {
  return prisma.whatsappBotEscalation.findMany({
    where: { workspaceId, projectId },
    orderBy: { createdAt: 'desc' },
    take: ESCALATIONS_PAGE_SIZE,
    select: {
      id: true, trigger: true, reason: true, clientMessage: true, createdAt: true,
      conversation: { select: { id: true, phoneE164: true, contactName: true, contactId: true } },
    },
  })
}

// Tope de la espera configurable (WhatsappBotConfig.agentWaitMins) y de
// conversaciones que procesa cada corrida del cron.
const MAX_AGENT_WAIT_MINS = 60
const DUE_BATCH_SIZE = 50

/**
 * Mensaje entrante fuera del horario del bot: no se responde ahora. Se agenda
 * la respuesta para la próxima apertura (`botReplyDueAt`, el mismo mecanismo
 * que la espera a los agentes: un mensaje nuevo la vuelve a fijar) y, si hay
 * mensaje de ausencia, se manda como mucho uno cada 12 h por conversación. Las
 * mismas condiciones que para responder: el bot tiene que seguir a cargo.
 */
async function handleOutOfHours({ account, conversation, config, tz, now }) {
  const fresh = await prisma.whatsappConversation.findUnique({
    where: { id: conversation.id },
    select: { botEnabled: true, isBlocked: true, phoneE164: true, outOfHoursNotifiedAt: true, botDelegatedAt: true },
  })
  if (!fresh?.botEnabled || fresh.isBlocked) return
  if (config.onlyNewConversations && await humanAlreadyReplied(conversation.id, fresh.botDelegatedAt)) return

  const opensAt = rules.nextOpening(config, now, tz)
  if (opensAt) {
    await prisma.whatsappConversation.updateMany({
      where: { id: conversation.id, botEnabled: true, isBlocked: false },
      data: { botReplyDueAt: opensAt },
    })
  }

  if (!rules.shouldSendOutOfHours(config, fresh, now)) return
  // Reclamo condicionado: dos mensajes seguidos no mandan dos avisos.
  const claimed = await prisma.whatsappConversation.updateMany({
    where: {
      id: conversation.id,
      OR: [{ outOfHoursNotifiedAt: null }, { outOfHoursNotifiedAt: { lte: new Date(now - rules.OUT_OF_HOURS_EVERY_MS) } }],
    },
    data: { outOfHoursNotifiedAt: now },
  })
  if (claimed.count !== 1) return
  await sendBotText({ account, conversationId: conversation.id, phoneE164: fresh.phoneE164, text: config.outOfHoursMessage.trim() })
}

/**
 * Punto de entrada del webhook para un mensaje entrante (no reacción).
 *
 * Prioridad a los agentes de IA (MCP): si el workspace configuró
 * `agentWaitMins` > 0 y tiene algún agente conectado (McpToken activo), el bot
 * NO responde al instante: agenda `botReplyDueAt` = ahora + N minutos y deja
 * que `runDueBotReplies` (cron de cada minuto) responda después, solo si en
 * ese rato nadie tomó ni contestó la conversación. Cada mensaje nuevo corre la
 * hora, así una ráfaga de mensajes del cliente recibe una sola respuesta.
 * Persistido en DB (no un setTimeout) para no perder respuestas en un deploy.
 * Sin espera configurada, o sin agentes, responde como siempre.
 */
async function handleInboundForBot({ account, conversation, contact }) {
  // Un proyecto con la sección apagada o un workspace sin el flag
  // `whatsapp_proyectos` no gasta IA (los mensajes igual se guardan).
  if (!(await isScopeActive(account.workspaceId, account.projectId ?? null))) return
  const config = await findBotConfig(account.workspaceId, account.projectId ?? null)
  if (!config?.enabled) return

  if (config.scheduleMode === 'hours') {
    const now = new Date()
    const tz = await rules.workspaceTimezone(account.workspaceId)
    if (!rules.isWithinSchedule(config, now, tz)) return handleOutOfHours({ account, conversation, config, tz, now })
  }

  const waitMins = Math.min(Math.max(Number(config.agentWaitMins) || 0, 0), MAX_AGENT_WAIT_MINS)
  if (waitMins > 0) {
    const agents = await prisma.mcpToken.count({ where: { workspaceId: account.workspaceId, revokedAt: null } })
    if (agents > 0) {
      await prisma.whatsappConversation.updateMany({
        where: { id: conversation.id, botEnabled: true, isBlocked: false },
        data: { botReplyDueAt: new Date(Date.now() + waitMins * 60 * 1000) },
      })
      return
    }
  }

  return maybeRespondWithBot({ account, conversation, contact })
}

const SESSION_WINDOW_MS = 24 * 60 * 60 * 1000

/**
 * Cron (cada minuto): responde las conversaciones cuya espera venció (la de
 * los agentes, o la próxima apertura del horario). Cada una se "reclama" con
 * un updateMany condicionado al mismo `botReplyDueAt` leído — si entró otro
 * mensaje y corrió la hora, o la tomó otra corrida, no se procesa dos veces.
 * Se saltea si:
 *  - el bot del workspace se apagó;
 *  - el horario está cerrado (una espera de agentes que venció fuera de
 *    horario): se vuelve a agendar para la próxima apertura;
 *  - pasaron las 24 h de la ventana de Meta: ya no se puede mandar texto libre;
 *  - el último mensaje ya es nuestro (alguien contestó mientras el bot
 *    esperaba, aunque no haya tomado el control). El mensaje de fuera de
 *    horario del propio bot no cuenta como respuesta.
 * `maybeRespondWithBot` además re-chequea `botEnabled` (un agente o una
 * persona que tomó el control lo apagó) y el resto de sus condiciones.
 */
async function runDueBotReplies(now = new Date()) {
  const due = await prisma.whatsappConversation.findMany({
    where: { botReplyDueAt: { lte: now } },
    select: { id: true, botReplyDueAt: true },
    orderBy: { botReplyDueAt: 'asc' },
    take: DUE_BATCH_SIZE,
  })

  let responded = 0
  const configs = new Map()
  const activeScopes = new Map()
  // Config por ámbito (Ventas o un proyecto), una lectura por ámbito en la corrida.
  const configFor = async (workspaceId, projectId) => {
    const key = `${workspaceId}:${projectId ?? 'ventas'}`
    if (!configs.has(key)) {
      const config = await findBotConfig(workspaceId, projectId)
      const tz = config?.scheduleMode === 'hours' ? await rules.workspaceTimezone(workspaceId) : null
      configs.set(key, { config, tz })
    }
    return configs.get(key)
  }
  for (const { id, botReplyDueAt } of due) {
    try {
      const claimed = await prisma.whatsappConversation.updateMany({
        where: { id, botReplyDueAt },
        data: { botReplyDueAt: null },
      })
      if (claimed.count !== 1) continue

      const conversation = await prisma.whatsappConversation.findUnique({
        where: { id },
        include: { account: true, contact: true },
      })
      if (!conversation?.account || !conversation.botEnabled || conversation.isBlocked) continue
      // Número desconectado: no hay por dónde responder.
      if (conversation.account.status === 'disconnected') continue
      // Proyecto apagado o workspace sin el flag: la espera se descarta.
      if (!(await isScopeActive(conversation.account.workspaceId, conversation.account.projectId ?? null, activeScopes))) continue

      const { config, tz } = await configFor(conversation.account.workspaceId, conversation.account.projectId ?? null)
      if (!config?.enabled) continue
      if (!rules.isWithinSchedule(config, now, tz)) {
        const opensAt = rules.nextOpening(config, now, tz)
        if (opensAt) await prisma.whatsappConversation.updateMany({ where: { id, botReplyDueAt: null }, data: { botReplyDueAt: opensAt } })
        continue
      }
      if (!conversation.lastInboundAt || now - new Date(conversation.lastInboundAt) > SESSION_WINDOW_MS) continue

      const last = await prisma.whatsappMessage.findFirst({
        where: { conversationId: id, reactionEmoji: null, senderType: { not: 'bot' } },
        orderBy: { id: 'desc' },
        select: { direction: true },
      })
      if (last?.direction !== 'in') continue

      await maybeRespondWithBot({ account: conversation.account, conversation, contact: conversation.contact })
      responded++
    } catch (err) {
      console.error('[WhatsApp Bot] Error respondiendo después de la espera (conversación', id, '):', err.message)
    }
  }
  return { due: due.length, responded }
}

module.exports = { maybeRespondWithBot, handleInboundForBot, runDueBotReplies, humanAlreadyReplied, saveConversationInsights, MAX_AGENT_WAIT_MINS, generateBotReply, findMatch, buildTranscript, buildExamplesBlock, listEscalations, DEFAULT_PROMPT, DEFAULT_HANDOFF_MESSAGE, REPLY_SCHEMA }
