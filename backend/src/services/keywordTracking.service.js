const prisma    = require('../lib/prisma')
const { runScope, chainPeriod } = require('../lib/jobRuns')
const { MARKETING_PROJECT_WHERE } = require('../lib/projectModules')
const { parseAIJson }         = require('../utils/parseAIJson')
const { logTokens }           = require('../lib/logTokens')
const { normalizeSiteUrl }    = require('../utils/seo')
const { querySearchConsole }  = require('./googleSearchConsole.service')
const { getValidAccessToken } = require('./tokenRefresh.service')

const { anthropic, assertTokenBudget } = require('../lib/claude')

// ─── Helpers ──────────────────────────────────────────────────────────────────

function currentMonthStr() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

function prevMonth(month) {
  const [y, m] = month.split('-').map(Number)
  const pm = m === 1 ? 12 : m - 1
  const py = m === 1 ? y - 1 : y
  return `${py}-${String(pm).padStart(2, '0')}`
}

function monthBounds(month) {
  const [y, m] = month.split('-').map(Number)
  const pad     = n => String(n).padStart(2, '0')
  const lastDay = new Date(y, m, 0).getDate()
  return { startDate: `${y}-${pad(m)}-01`, endDate: `${y}-${pad(m)}-${pad(lastDay)}` }
}

// ─── Guardar rankings del mes ──────────────────────────────────────────────────

/**
 * Obtiene los datos GSC del mes, hace match con las keywords trackeadas
 * y hace upsert de KeywordRanking para cada una.
 */
async function saveMonthKeywordRankings(projectId, workspaceId, month) {
  const tracked = await prisma.trackedKeyword.findMany({
    where: { projectId, workspaceId },
  })
  if (!tracked.length) return

  const [integration, project] = await Promise.all([
    prisma.projectIntegration.findUnique({
      where: { projectId_type: { projectId, type: 'google_search_console' } },
    }),
    prisma.project.findUnique({
      where: { id: projectId },
      select: { websiteUrl: true },
    }),
  ])

  if (!integration || integration.status !== 'active') return

  const siteUrl = normalizeSiteUrl(integration.propertyId || project?.websiteUrl)
  if (!siteUrl) return

  const accessToken = await getValidAccessToken(integration)
  const { startDate, endDate } = monthBounds(month)
  const country = integration.country || 'arg'

  // Una sola query para top 100 queries del mes, filtrada por país
  let rows = []
  try {
    rows = await querySearchConsole(accessToken, siteUrl, {
      startDate,
      endDate,
      type: 'web',
      dimensions: ['query'],
      rowLimit: 100,
      ...(country !== 'all' ? {
        dimensionFilterGroups: [{ filters: [{ dimension: 'country', operator: 'equals', expression: country }] }],
      } : {}),
    })
  } catch (err) {
    console.error(`[KeywordTracking] Error GSC proyecto ${projectId}:`, err.message)
    return
  }

  // Mapa query.toLowerCase() → row
  const rowMap = {}
  for (const r of rows) {
    rowMap[r.keys[0].toLowerCase()] = r
  }

  // Qué URL rankea cada keyword: el plan de acción la necesita para decir en qué página
  // actuar. Best-effort: si falla, se guardan las métricas igual y la URL queda null.
  const pagesByQuery = await fetchTopPages(accessToken, siteUrl, {
    startDate, endDate, country, queries: tracked.map(k => k.query), projectId,
  })

  for (const kw of tracked) {
    const row = rowMap[kw.query.toLowerCase()]
    const pages = pagesByQuery.get(kw.query.toLowerCase()) ?? null
    const pageFields = pages ? { topPage: pages.topPage, pageCount: pages.pageCount } : {}
    await prisma.keywordRanking.upsert({
      where: { trackedKeywordId_month: { trackedKeywordId: kw.id, month } },
      create: {
        trackedKeywordId: kw.id,
        projectId,
        workspaceId,
        month,
        clicks:      row ? Math.round(row.clicks)      : 0,
        impressions: row ? Math.round(row.impressions)  : 0,
        ctr:         row ? row.ctr                      : 0,
        position:    row ? row.position                 : 0,
        ...pageFields,
      },
      update: {
        clicks:      row ? Math.round(row.clicks)      : 0,
        impressions: row ? Math.round(row.impressions)  : 0,
        ctr:         row ? row.ctr                      : 0,
        position:    row ? row.position                 : 0,
        ...pageFields,
      },
    })
  }
}

// Las keywords se piden por regex exacta de a tandas: el filtro de Search Console tiene
// un largo máximo y una sola expresión con 100 keywords no entra.
const TOP_PAGE_BATCH = 20

function escapeRe2(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Por cada keyword trackeada, la URL con más impresiones en el período y en cuántas URLs
 * distintas apareció. Consulta query+page filtrada a esas keywords (no el top 100 general:
 * con la dimensión page las filas se multiplican y las keywords chicas quedaban afuera).
 *
 * @returns {Promise<Map<string, {topPage: string, pageCount: number}>>} query en minúscula → datos
 */
async function fetchTopPages(accessToken, siteUrl, { startDate, endDate, country, queries, projectId }) {
  const out = new Map()
  const unique = [...new Set(queries.map(q => q.toLowerCase()))]
  for (let i = 0; i < unique.length; i += TOP_PAGE_BATCH) {
    const batch = unique.slice(i, i + TOP_PAGE_BATCH)
    const filters = [{ dimension: 'query', operator: 'includingRegex', expression: `(?i)^(${batch.map(escapeRe2).join('|')})$` }]
    if (country !== 'all') filters.push({ dimension: 'country', operator: 'equals', expression: country })
    let rows = []
    try {
      rows = await querySearchConsole(accessToken, siteUrl, {
        startDate, endDate, type: 'web',
        dimensions: ['query', 'page'],
        rowLimit: 1000,
        dimensionFilterGroups: [{ filters }],
      })
    } catch (err) {
      console.error(`[KeywordTracking] No se pudo leer la URL que rankea (proyecto ${projectId}):`, err.message)
      continue
    }
    const acc = new Map()
    for (const r of rows ?? []) {
      const q = String(r.keys[0]).toLowerCase()
      if (!acc.has(q)) acc.set(q, [])
      acc.get(q).push({ page: r.keys[1], impressions: r.impressions || 0 })
    }
    for (const [q, pages] of acc) {
      pages.sort((a, b) => b.impressions - a.impressions)
      out.set(q, { topPage: pages[0].page, pageCount: pages.length })
    }
  }
  return out
}

// ─── Análisis IA (SKILL.md) ───────────────────────────────────────────────────

/**
 * Genera análisis estratégico de una keyword con Claude Haiku.
 * Incluye: intención, dificultad, Opportunity Score, potencial GEO,
 * topic cluster, variantes long-tail y recomendaciones.
 */
async function generateKeywordAnalysis(trackedKeywordId, workspaceId) {
  await assertTokenBudget(workspaceId) // 429 si el workspace agotó su presupuesto mensual de IA
  const kw = await prisma.trackedKeyword.findUnique({
    where: { id: trackedKeywordId },
    include: {
      rankings: {
        orderBy: { month: 'desc' },
        take: 6,
      },
      project: { select: { name: true, websiteUrl: true } },
    },
  })
  if (!kw) throw new Error('Keyword no encontrada')

  const siteUrl = kw.project?.websiteUrl || '(sin URL)'

  // Construir tabla de historial para el prompt
  const historyLines = kw.rankings.length
    ? kw.rankings.map(r =>
        `  ${r.month} | pos: ${r.position.toFixed(1)} | clicks: ${r.clicks} | impresiones: ${r.impressions}`
      ).join('\n')
    : '  (sin datos históricos aún — keyword recién agregada)'

  const latestRanking = kw.rankings[0]
  const prevRanking   = kw.rankings[1]
  const avgImpressions = kw.rankings.length
    ? Math.round(kw.rankings.reduce((s, r) => s + r.impressions, 0) / kw.rankings.length)
    : 0

  const tendenciaCtx = latestRanking && prevRanking
    ? latestRanking.position < prevRanking.position
      ? 'mejorando (posición bajando en número = subiendo en ranking)'
      : latestRanking.position > prevRanking.position
        ? 'bajando'
        : 'estable'
    : latestRanking
      ? 'nueva (primer mes de datos)'
      : 'sin datos'

  const prompt = `Sos un experto en SEO y GEO (Generative Engine Optimization). Analizá la keyword "${kw.query}" para el sitio ${siteUrl} del proyecto "${kw.project?.name}".

Datos de Search Console (últimos meses, del más reciente al más antiguo):
${historyLines}

Tendencia actual: ${tendenciaCtx}
Impresiones promedio: ${avgImpressions}

Tu análisis debe seguir la metodología del SKILL de keyword research:
- Clasificar la intención de búsqueda y asignar un valor numérico (informacional=1, navegacional=1, comercial=2, transaccional=3)
- Estimar la dificultad de ranking en escala 1-100 basándote en el tipo de keyword, su longitud, especificidad y competencia esperada en el mercado hispanohablante
- Calcular el Opportunity Score con la fórmula: (impresiones_promedio × intentValue) / dificultad
- Evaluar el potencial GEO: ¿es esta keyword del tipo que los sistemas de IA (ChatGPT, Perplexity, Google SGE) podrían responder directamente? (preguntas, definiciones, comparaciones → alto potencial)
- Sugerir un topic cluster con contenido pilar y subtemas satélite
- Generar 3 variantes long-tail
- Dar 2 recomendaciones concretas para mejorar el posicionamiento

Respondé SOLO con un JSON válido, sin markdown ni texto adicional:
{
  "intencion": "informacional|navegacional|comercial|transaccional",
  "intentValue": 1,
  "dificultad": 45,
  "opportunityScore": 14.2,
  "potencialGeo": "alto|medio|bajo",
  "motivoGeo": "string corto (1 oración) explicando por qué tiene ese potencial GEO",
  "tendencia": "mejorando|estable|bajando|nueva",
  "resumen": "2-3 oraciones sobre el estado actual de esta keyword y su oportunidad",
  "tipoContenido": "guía|comparativa|landing|post|faq|otro",
  "topicCluster": {
    "pillar": "Título sugerido para el contenido pilar (H1)",
    "clusters": ["Subtema 1", "Subtema 2", "Subtema 3"]
  },
  "longTail": ["variante long-tail 1", "variante long-tail 2", "variante long-tail 3"],
  "recomendaciones": ["Acción concreta 1 (mencioná números si es posible)", "Acción concreta 2"]
}`

  const response = await anthropic.messages.create({
    model:      'claude-haiku-4-5-20251001',
    max_tokens: 900,
    messages:   [{ role: 'user', content: prompt }],
  })

  logTokens('keywordAnalysis', null, response.usage, workspaceId)
    .catch(err => console.error('[KeywordTracking] Error al registrar tokens de IA:', err.message))

  const parsed = parseAIJson(response.content[0].text)

  await prisma.trackedKeyword.update({
    where: { id: trackedKeywordId },
    data: {
      analysisContent:   JSON.stringify(parsed),
      analysisUpdatedAt: new Date(),
    },
  })

  return parsed
}

// ─── Cron: guardar rankings semanales del mes actual ─────────────────────────

/**
 * Ejecutado semanalmente: actualiza rankings del mes en curso para todos los
 * proyectos con GSC activo y al menos 1 keyword trackeada.
 * Usa upsert, por lo que sobreescribe el dato del mes actual con datos frescos.
 */
async function saveCurrentMonthKeywordRankings() {
  const now   = new Date()
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`

  const projects = await prisma.trackedKeyword.findMany({
    where:    { project: { active: true, ...MARKETING_PROJECT_WHERE } },
    select:   { projectId: true, workspaceId: true },
    distinct: ['projectId'],
  })

  console.log(`[KeywordTracking] Actualizando rankings de ${month} (mes actual) para ${projects.length} proyecto(s)...`)
  let saved = 0
  for (const { projectId, workspaceId } of projects) {
    try {
      await saveMonthKeywordRankings(projectId, workspaceId, month)
      saved++
    } catch (err) {
      console.error(`[KeywordTracking] Error en proyecto ${projectId}:`, err.message)
    }
    await new Promise(r => setTimeout(r, 500))
  }
  console.log(`[KeywordTracking] ${saved}/${projects.length} proyectos actualizados (mes actual).`)
}

// ─── Cron: guardar rankings del mes anterior ──────────────────────────────────

/**
 * Ejecutado el 1° de cada mes: guarda rankings del mes que acaba de cerrar
 * para todos los proyectos con GSC activo y al menos 1 keyword trackeada.
 */
async function saveAllKeywordRankings() {
  const now   = new Date()
  const month = prevMonth(
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  )

  // Proyectos con keywords trackeadas + GSC activo
  const { enabledWorkspaceIds } = require('../lib/featureFlags')
  const enabled = await enabledWorkspaceIds('marketing')
  const projects = enabled.size === 0 ? [] : await prisma.trackedKeyword.findMany({
    where:   { workspaceId: { in: [...enabled] }, project: { active: true, ...MARKETING_PROJECT_WHERE } },
    select:  { projectId: true, workspaceId: true },
    distinct: ['projectId'],
  })

  console.log(`[KeywordTracking] Guardando rankings de ${month} para ${projects.length} proyecto(s)...`)
  let saved = 0
  for (const { projectId, workspaceId } of projects) {
    try {
      // Registrado por proyecto (auditoría 8.2).
      const r = await runScope('KeywordRankings', chainPeriod(), projectId, () => saveMonthKeywordRankings(projectId, workspaceId, month))
      if (!r.skipped) saved++
    } catch (err) {
      console.error(`[KeywordTracking] Error en proyecto ${projectId}:`, err.message)
    }
  }
  console.log(`[KeywordTracking] ${saved}/${projects.length} proyectos procesados.`)
}

module.exports = {
  saveMonthKeywordRankings,
  fetchTopPages,
  generateKeywordAnalysis,
  saveAllKeywordRankings,
  saveCurrentMonthKeywordRankings,
  currentMonthStr,
}
