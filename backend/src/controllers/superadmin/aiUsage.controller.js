const prisma = require('../../lib/prisma')
const { getSettings } = require('../../lib/platformSettings')
const { DEFAULT_TZ } = require('../../utils/dates')

// Tarifa legacy (PlatformSetting) para las filas sin costo registrado: las
// anteriores a 2026-12-24 y las llamadas directas a anthropic.messages.create
// que no pasan el modelo. Las demás traen `costUsd`, calculado al registrar con
// el precio de su modelo (lib/aiModels.js).
function calcTokenCost(inputTokens, outputTokens, costs) {
  return (inputTokens / 1_000_000) * costs.haikuInputCostPer1M
       + (outputTokens / 1_000_000) * costs.haikuOutputCostPer1M
}

// Clave de agrupación → costo legacy de sus filas sin costUsd.
function legacyCostMap(rows, keyOf, costs) {
  return new Map(rows.map(r => [keyOf(r), calcTokenCost(r._sum.inputTokens || 0, r._sum.outputTokens || 0, costs)]))
}

// Costo de un grupo: lo registrado + lo legacy cotizado con la tarifa de SuperAdmin.
function groupCost(row, legacy, key) {
  return Number(row._sum.costUsd || 0) + (legacy.get(key) || 0)
}

/**
 * GET /api/superadmin/ai-tokens
 * Estadísticas de uso de tokens de IA.
 * Query params:
 *   ?period=all|30d|7d  (default: all)
 */
async function getAiTokenStats(req, res, next) {
  try {
    const { period = 'all' } = req.query
    let dateFilter = {}
    if (period === '30d') {
      const from = new Date(); from.setDate(from.getDate() - 30)
      dateFilter = { createdAt: { gte: from } }
    } else if (period === '7d') {
      const from = new Date(); from.setDate(from.getDate() - 7)
      dateFilter = { createdAt: { gte: from } }
    }

    const costs = await getSettings(['haikuInputCostPer1M', 'haikuOutputCostPer1M'])

    const legacyWhere = { ...dateFilter, costUsd: null }
    const [globalByService, workspaces, byWorkspaceAndService, dailySeries, legacyByService, legacyByWorkspaceAndService] = await Promise.all([
      // Totales globales agrupados por servicio
      prisma.aiTokenLog.groupBy({
        by: ['service'],
        where: dateFilter,
        _sum: { inputTokens: true, outputTokens: true, costUsd: true },
        orderBy: { _sum: { inputTokens: 'desc' } },
      }),

      // Info de todos los workspaces (para enriquecer resultados)
      prisma.workspace.findMany({
        select: { id: true, name: true, slug: true, status: true },
      }),

      // Totales por workspace + servicio
      prisma.aiTokenLog.groupBy({
        by: ['workspaceId', 'service'],
        where: dateFilter,
        _sum: { inputTokens: true, outputTokens: true, costUsd: true },
      }),

      // Serie diaria (últimos 30 días siempre) para el gráfico de evolución
      prisma.aiTokenLog.groupBy({
        by: ['service'],
        where: { createdAt: { gte: (() => { const d = new Date(); d.setDate(d.getDate() - 30); return d })() } },
        _sum: { inputTokens: true, outputTokens: true },
      }),

      // Las filas sin costo registrado, para cotizarlas con la tarifa legacy
      prisma.aiTokenLog.groupBy({ by: ['service'], where: legacyWhere, _sum: { inputTokens: true, outputTokens: true } }),
      prisma.aiTokenLog.groupBy({ by: ['workspaceId', 'service'], where: legacyWhere, _sum: { inputTokens: true, outputTokens: true } }),
    ])

    const wsMap = Object.fromEntries(workspaces.map(w => [w.id, w]))
    const legacySvc = legacyCostMap(legacyByService, r => r.service, costs)
    const legacyWsSvc = legacyCostMap(legacyByWorkspaceAndService, r => `${r.workspaceId}:${r.service}`, costs)

    // Calcular totales globales
    const totalInput  = globalByService.reduce((s, r) => s + (r._sum.inputTokens  || 0), 0)
    const totalOutput = globalByService.reduce((s, r) => s + (r._sum.outputTokens || 0), 0)

    // Armar breakdown por servicio
    const byService = globalByService.map(r => ({
      service:       r.service,
      inputTokens:   r._sum.inputTokens  || 0,
      outputTokens:  r._sum.outputTokens || 0,
      total:         (r._sum.inputTokens || 0) + (r._sum.outputTokens || 0),
      estimatedCost: groupCost(r, legacySvc, r.service),
    }))

    // Agrupar por workspace
    const byWorkspaceMap = {}
    for (const row of byWorkspaceAndService) {
      const wid = row.workspaceId
      if (!byWorkspaceMap[wid]) {
        byWorkspaceMap[wid] = {
          workspaceId:   wid,
          name:          wsMap[wid]?.name  ?? `Workspace #${wid}`,
          slug:          wsMap[wid]?.slug  ?? '',
          status:        wsMap[wid]?.status ?? 'unknown',
          inputTokens:   0,
          outputTokens:  0,
          total:         0,
          estimatedCost: 0,
          byService:     [],
        }
      }
      const inp  = row._sum.inputTokens  || 0
      const out  = row._sum.outputTokens || 0
      const cost = groupCost(row, legacyWsSvc, `${wid}:${row.service}`)
      byWorkspaceMap[wid].inputTokens  += inp
      byWorkspaceMap[wid].outputTokens += out
      byWorkspaceMap[wid].total        += inp + out
      byWorkspaceMap[wid].estimatedCost += cost
      byWorkspaceMap[wid].byService.push({
        service:       row.service,
        inputTokens:   inp,
        outputTokens:  out,
        total:         inp + out,
        estimatedCost: cost,
      })
    }

    // Incluir workspaces sin uso (total = 0) no tiene sentido, solo los que tienen logs
    const byWorkspace = Object.values(byWorkspaceMap)
      .sort((a, b) => b.total - a.total)

    res.json({
      period,
      totalInputTokens:  totalInput,
      totalOutputTokens: totalOutput,
      totalTokens:       totalInput + totalOutput,
      estimatedCostUsd:  byService.reduce((sum, r) => sum + r.estimatedCost, 0),
      legacyCosts:       costs,
      byService,
      byWorkspace,
    })
  } catch (err) { next(err) }
}

/**
 * GET /api/superadmin/whatsapp-usage?month=YYYY-MM
 * Uso de WhatsApp por workspace/mes, con dos costos al lado:
 * - IA del bot (respuestas, pruebas y resumen de documentos): `costUsd` de
 *   AiTokenLog (services/whatsappBotUsage.service.js);
 * - Meta, ESTIMADO por mensaje entregado según la categoría, con los 1.000
 *   mensajes de servicio gratis por número y la ventana de los anuncios
 *   (services/whatsappMetaCost.service.js). Con las tarifas en 0 (sin
 *   configurar) no hay costo de Meta, solo volumen.
 */
async function getWhatsappUsageStats(req, res, next) {
  try {
    const { computeAllWorkspacesWhatsappUsage } = require('../../services/whatsappUsage.service')
    const { estimateAllMetaCost } = require('../../services/whatsappMetaCost.service')
    const { monthlyUsage } = require('../../services/whatsappBotUsage.service')
    const { todayString } = require('../../utils/dates')
    const month = req.query.month || todayString(DEFAULT_TZ).slice(0, 7)

    const [rows, meta, workspaces] = await Promise.all([
      computeAllWorkspacesWhatsappUsage(month),
      estimateAllMetaCost(month),
      prisma.workspace.findMany({ select: { id: true, name: true, slug: true, status: true } }),
    ])
    const wsMap = Object.fromEntries(workspaces.map(w => [w.id, w]))
    // La IA de todos los bots del workspace (Ventas y proyectos).
    const aiByWorkspace = new Map(await Promise.all(rows.map(async r => [r.workspaceId, (await monthlyUsage(r.workspaceId, month, { allScopes: true })).cost.total])))
    // Datos de cada número, para el desglose por cuenta (Ventas o el proyecto).
    const accountIds = [...new Set(rows.flatMap(r => r.accounts.map(a => a.accountId)).filter(Boolean))]
    const accountRows = accountIds.length
      ? await prisma.whatsappAccount.findMany({
          where: { id: { in: accountIds } },
          select: { id: true, displayPhoneNumber: true, status: true, projectId: true, project: { select: { name: true } } },
        })
      : []
    const accountMap = new Map(accountRows.map(a => [a.id, a]))
    // 4 decimales: el costo de IA de un workspace chico son fracciones de centavo.
    const round4 = n => Math.round(n * 10000) / 10000

    const byWorkspace = rows
      .map(r => {
        const metaCost = meta.workspaces.get(r.workspaceId)?.totalUsd || 0
        const aiCost = aiByWorkspace.get(r.workspaceId) || 0
        const metaByAccount = new Map((meta.workspaces.get(r.workspaceId)?.accounts || []).map(a => [a.accountId, a.totalUsd]))
        const accounts = r.accounts.map(a => {
          const info = accountMap.get(a.accountId)
          return {
            ...a,
            displayPhoneNumber: info?.displayPhoneNumber ?? null,
            status: info?.status ?? null,
            projectId: info?.projectId ?? null,
            projectName: info?.project?.name ?? null,
            metaCostUsd: round4(metaByAccount.get(a.accountId) || 0),
          }
        })
        return {
          ...r,
          accounts,
          name: wsMap[r.workspaceId]?.name ?? `Workspace #${r.workspaceId}`,
          slug: wsMap[r.workspaceId]?.slug ?? '',
          status: wsMap[r.workspaceId]?.status ?? 'unknown',
          aiCostUsd: round4(aiCost),
          metaCostUsd: round4(metaCost),
          estimatedCostUsd: round4(aiCost + metaCost),
        }
      })
      .sort((a, b) => b.messagesOut - a.messagesOut)

    const sumOf = key => round4(byWorkspace.reduce((acc, w) => acc + w[key], 0))
    const totals = {
      messagesIn: byWorkspace.reduce((acc, w) => acc + w.messagesIn, 0),
      messagesOut: byWorkspace.reduce((acc, w) => acc + w.messagesOut, 0),
      templatesSent: byWorkspace.reduce((acc, w) => acc + w.templatesSent, 0),
      conversationsActive: byWorkspace.reduce((acc, w) => acc + w.conversationsActive, 0),
      aiCostUsd: sumOf('aiCostUsd'),
      metaCostUsd: sumOf('metaCostUsd'),
      estimatedCostUsd: sumOf('estimatedCostUsd'),
    }

    res.json({ month, metaRates: meta.rates, metaRatesDate: meta.ratesDate, metaRatesConfigured: meta.ratesConfigured, totals, byWorkspace })
  } catch (err) { next(err) }
}

module.exports = { getAiTokenStats, getWhatsappUsageStats }
