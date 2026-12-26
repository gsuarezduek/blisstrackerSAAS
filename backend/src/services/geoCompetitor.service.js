const prisma = require('../lib/prisma')
const {
  collectSiteData, computeGeoSignals, analyzeWithAi, componentColumns, buildPrompt, guardAiFacts,
} = require('./geoAudit.service')
const { METHODOLOGY_VERSION } = require('../lib/geoScore')
const { normalizeSiteUrl } = require('../lib/geoCompetitorUrl')

// Diagnóstico GEO de un competidor (GeoCompetitorAudit). El mismo motor que el del
// proyecto (collectSiteData + buildPrompt + analyzeWithAi) sobre otra URL, con tres
// diferencias a propósito:
//   - sin briefs ni Domain Rating del proyecto: son datos del cliente, no del competidor;
//   - sin el contexto de la corrida anterior: las tareas del equipo son del sitio propio;
//   - en la misma corrida se vuelve a leer el sitio propio (sin IA) para que las dos
//     columnas de señales sean de la misma fecha y con el mismo rastreo.
// El score propio no se recalcula: es una foto del último diagnóstico completado del
// proyecto, con su fecha (la UI la muestra).

async function setStep(id, step) {
  await prisma.geoCompetitorAudit.update({ where: { id }, data: { errorMsg: step } })
    .catch(err => console.error('[GeoCompetitor] Error al actualizar paso:', err.message))
}

async function latestOwnAudit(projectId, workspaceId) {
  const a = await prisma.geoAudit.findFirst({
    where:   { projectId, workspaceId, status: 'completed' },
    orderBy: { createdAt: 'desc' },
    select:  {
      id: true, score: true, createdAt: true,
      citability: true, brandAuthority: true, eeat: true, technical: true, schema: true, platforms: true,
    },
  })
  return a ?? null
}

async function runCompetitorAnalysis(id, { workspaceId, projectId, userId, url, competitorName }) {
  const logTag = `competidor ${id}`
  try {
    await prisma.geoCompetitorAudit.update({
      where: { id },
      data:  { status: 'running', errorMsg: 'Conectando con el sitio del competidor…' },
    })

    const { hasTokenBudget } = require('../lib/tokenBudget')
    if (!(await hasTokenBudget(workspaceId))) {
      await prisma.geoCompetitorAudit.update({ where: { id }, data: { status: 'failed', errorMsg: 'Límite mensual de tokens de IA alcanzado.' } })
      return
    }

    const project = await prisma.project.findUnique({ where: { id: projectId }, select: { websiteUrl: true } })
    const ownUrl = normalizeSiteUrl(project?.websiteUrl)

    // El sitio propio se lee en paralelo y es best-effort: si se cae, la comparación de
    // señales queda vacía pero el análisis del competidor igual sirve.
    const [site, ownSite, ownAudit] = await Promise.all([
      collectSiteData(url, { onStep: step => setStep(id, step), logTag }),
      ownUrl
        ? collectSiteData(ownUrl, { logTag: `${logTag}, sitio propio` }).catch(err => {
          console.error(`[GeoCompetitor] No se pudo leer el sitio propio (${logTag}):`, err.message)
          return null
        })
        : Promise.resolve(null),
      latestOwnAudit(projectId, workspaceId),
    ])
    const { pageData, robotsData, llmsData, aiDiscovery, extraPages, napRows } = site

    await setStep(id, 'Analizando con IA (esto puede tardar unos segundos)…')
    const prompt = buildPrompt(
      url, pageData, robotsData, llmsData, aiDiscovery, '',
      { name: competitorName, websiteUrl: url }, extraPages, napRows, [],
    )
    const { result: aiResult, totalTokens } = await analyzeWithAi(prompt, { workspaceId, userId, logTag })
    // Mismo filtro que el diagnóstico propio: un dato duro del competidor que no está en
    // su sitio es igual de inventado.
    const result = guardAiFacts(aiResult, site, { project: { name: competitorName, websiteUrl: url } })

    await setStep(id, 'Guardando resultados…')
    await prisma.geoCompetitorAudit.update({
      where: { id },
      data: {
        status:     'completed',
        score:      Number(result.score),
        ...componentColumns(result.components),
        findings:   JSON.stringify(result.items ?? []),
        rawData:    JSON.stringify({
          competitorSignals: computeGeoSignals(site),
          ownSignals:        ownSite ? computeGeoSignals(ownSite) : null,
          ownUrl,
          ownAudit,
          negativeSignals:   result.negativeSignals ?? [],
          methodologyVersion: METHODOLOGY_VERSION,
        }),
        tokensUsed: totalTokens,
        errorMsg:   null,
      },
    })
  } catch (err) {
    console.error(`[GeoCompetitor] Error en ${logTag}:`, err.message)
    await prisma.geoCompetitorAudit.update({
      where: { id },
      data:  { status: 'failed', errorMsg: err.message?.slice(0, 500) ?? 'Error desconocido' },
    }).catch(e => console.error('[GeoCompetitor] Error al marcar como fallido:', e.message))
  }
}

module.exports = { runCompetitorAnalysis }
