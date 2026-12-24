const prisma = require('./prisma')
const { usageTokens, costUsd } = require('./aiModels')

/**
 * Persiste el uso de tokens de una llamada a Claude (no bloquea, nunca lanza).
 * Con `model` guarda también los tokens de caché y el costo en USD con la
 * tarifa del día (lib/aiModels.js); sin modelo, o con uno que no está en la
 * tabla, `costUsd` queda null y SuperAdmin lo cotiza con la tarifa legacy.
 *
 * @param {string} service  etiqueta del servicio (ej. 'insight', 'whatsapp_bot')
 * @param {number|null} userId
 * @param {object} usage  el `usage` de Anthropic
 * @param {number|null} [workspaceId]
 * @param {{ model?: string|null, projectId?: number|null }} [meta]
 */
async function logTokens(service, userId, usage, workspaceId, { model = null, projectId = null } = {}) {
  try {
    const tokens = usageTokens(usage || {})
    const cost = model ? costUsd(model, tokens) : null
    await prisma.aiTokenLog.create({
      data: {
        service,
        userId:      userId      ?? null,
        workspaceId: workspaceId ?? null,
        projectId:   projectId   ?? null,
        model:       model       ?? null,
        ...tokens,
        costUsd:     cost == null ? null : cost.toFixed(6),
      },
    })
  } catch (err) {
    console.error('[logTokens] Error al guardar uso de tokens:', err.message)
  }
}

module.exports = { logTokens }
