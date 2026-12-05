const express = require('express')
const router  = express.Router()
const { auth }             = require('../middleware/auth')
const { resolveWorkspace } = require('../middleware/workspace')
const { requireFeatureFlag } = require('../lib/featureFlags')
const { moduleAccessGuard } = require('../lib/moduleAccess')
const { requireProjectModulePrefix } = require('../middleware/projectPrivacy')

const geo               = require('../controllers/geo.controller')
const integrations      = require('../controllers/integrations.controller')
const analytics         = require('../controllers/analytics.controller')
const searchConsole     = require('../controllers/searchConsole.controller')
const analyticsSnapshot = require('../controllers/analyticsSnapshot.controller')
const pageSpeed         = require('../controllers/pageSpeed.controller')
const keywords          = require('../controllers/keywordTracking.controller')
const healthScore       = require('../controllers/healthScore.controller')
const metaIntegrations  = require('../controllers/integrations.meta.controller')
const instagram         = require('../controllers/instagram.controller')
const tiktokIntegrations = require('../controllers/integrations.tiktok.controller')
const tiktok             = require('../controllers/tiktok.controller')
const youtube            = require('../controllers/youtube.controller')
const linkedinIntegrations = require('../controllers/integrations.linkedin.controller')
const linkedin             = require('../controllers/linkedin.controller')
const facebook             = require('../controllers/facebook.controller')
const metaAds           = require('../controllers/metaAds.controller')
const googleAds         = require('../controllers/googleAds.controller')
const chatgptAds        = require('../controllers/chatgptAds.controller')
const backlinks         = require('../controllers/backlinks.controller')
const prospects         = require('../controllers/backlinkProspects.controller')
const monthlyReport = {
  ...require('../controllers/monthlyReport/reportCrud.controller'),
  ...require('../controllers/monthlyReport/reportGeneration.controller'),
  ...require('../controllers/monthlyReport/reportPublishing.controller'),
  ...require('../controllers/monthlyReport/reportPdf.controller'),
}
const cannibalization   = require('../controllers/cannibalization.controller')
const competitors       = require('../controllers/competitors.controller')
const adsSnapshot       = require('../controllers/adsSnapshot.controller')
const summary = {
  ...require('../controllers/marketingSummary/webSummary.controller'),
  ...require('../controllers/marketingSummary/rrssSummary.controller'),
  ...require('../controllers/marketingSummary/adsSummary.controller'),
  ...require('../controllers/marketingSummary/reportsSummary.controller'),
}
const objectives        = require('../controllers/marketingObjectives.controller')
const seoOpportunities  = require('../controllers/seoOpportunities.controller')
const contentBrief      = require('../controllers/contentBrief.controller')
const onPageAudit       = require('../controllers/onPageAudit.controller')
const geoVisibility      = require('../controllers/geoVisibility.controller')
const geoCompetitor      = require('../controllers/geoCompetitor.controller')
const contentGap        = require('../controllers/contentGap.controller')
const blogSeo           = require('../controllers/blogSeo.controller')
const adsAdvisor        = require('../controllers/adsAdvisor.controller')
const rrssAdvisor       = require('../controllers/rrssAdvisor.controller')
const marketingPending  = require('../controllers/marketingPending.controller')
const marketingRefresh  = require('../controllers/marketingRefresh.controller')

// ─── SIN AUTH — Los callbacks OAuth no llevan Authorization header ────────────
router.get('/integrations/google/callback',    integrations.handleCallback)
router.get('/integrations/meta/callback',      metaIntegrations.handleMetaCallback)
router.get('/integrations/meta-ads/callback',  metaIntegrations.handleMetaAdsCallback)
router.get('/integrations/tiktok/callback',    tiktokIntegrations.handleTikTokCallback)
router.get('/integrations/linkedin/callback',  linkedinIntegrations.handleLinkedinCallback)
router.get('/integrations/facebook/callback',  metaIntegrations.handleFacebookCallback)

// ─── CON AUTH — todo lo demás requiere usuario autenticado y workspace ─────────
router.use(auth, resolveWorkspace)
router.use(requireFeatureFlag('marketing'))
router.use(moduleAccessGuard('marketing'))
// Gate de proyectos privados — por prefijo de path (no router.param): acá ':id'
// se reusa para otra cosa en rutas que no son de proyecto (ej. '/geo/audits/:id'
// es el id del GeoAudit). Ver middleware/projectPrivacy.js y concepto "Proyectos
// privados" en CLAUDE.md. '/summary/*', '/geo/*' y los *-auth-url/callback no
// matchean este prefijo: los resúmenes y GEO filtran con visibleProjectWhere, y cada
// *-auth-url busca el proyecto (que viaja en ?projectId=) con ese mismo filtro.
//
// El mismo middleware resuelve el gate de módulo por proyecto: un proyecto con
// Marketing apagado no existe para esta sección (404), tampoco para las tools de
// MCP, que entran por estas mismas rutas. Ver concepto "Marketing y Contenido por
// proyecto" en CLAUDE.md.
router.use('/projects/:id', requireProjectModulePrefix('marketing'))

// Mailing (email marketing por proyecto). Flag propio, opt-in por workspace.
router.use('/projects/:id/mailing', requireFeatureFlag('mailing'), require('./mailing.routes'))

// GEO
router.post('/geo/audit',                    geo.runAudit)
router.get('/geo/audits',                    geo.listAudits)
router.get('/geo/audits/:id',                geo.getAudit)
router.delete('/geo/audits/:id',             geo.deleteAudit)
router.get('/geo/audits/:id/llms-txt',       geo.generateLlmsTxt)
router.post('/geo/audits/:id/schema',        geo.generateSchemaOrg)
router.post('/geo/audits/:auditId/findings/:itemIndex/task', geo.linkFindingTask)

// Integraciones: OAuth + gestión
router.get('/integrations/google/auth-url',                    integrations.getAuthUrl)
router.get('/integrations/meta/auth-url',                      metaIntegrations.getMetaAuthUrl)
router.get('/integrations/meta-ads/auth-url',                  metaIntegrations.getMetaAdsAuthUrl)
router.post('/projects/:id/integrations/instagram/connect-token',  metaIntegrations.connectInstagramToken)
router.post('/projects/:id/integrations/instagram/connect-scrape', instagram.connectScrape)
router.post('/projects/:id/integrations/meta-ads/connect-token',   metaIntegrations.connectMetaAdsToken)
router.post('/projects/:id/integrations/chatgpt-ads/connect-token', chatgptAds.connectChatgptAdsToken)
router.get('/projects/:id/integrations/meta-ads/pending/:pendingId', metaIntegrations.getMetaAdsPendingAccounts)
router.post('/projects/:id/integrations/meta-ads/connect-pending', metaIntegrations.connectMetaAdsPending)
router.get('/projects/:id/integrations/meta-ads/accounts',      metaIntegrations.getMetaAdsAccounts)
router.put('/projects/:id/integrations/meta-ads/accounts',      metaIntegrations.setMetaAdsAccounts)
router.post('/projects/:id/integrations/connect-existing',    integrations.connectExisting)
router.get('/projects/:id/integrations',                      integrations.listIntegrations)
// Estado de TODAS las fuentes (conectadas, vencidas y sin conectar) + a dónde ir a
// conectarlas. Cross-proyecto sin `projectId`, así que va fuera del prefijo
// '/projects/:id' y resuelve el gate de proyectos privados adentro del handler.
router.get('/connections',                                    integrations.connectionsStatus)
router.patch('/projects/:id/integrations/:type',              integrations.updateIntegration)
router.get('/projects/:id/integrations/:type/disconnect-preview', integrations.disconnectPreview)
router.delete('/projects/:id/integrations/:type',             integrations.disconnect)

// Datos en tiempo real de integraciones
router.get('/projects/:id/analytics',                      analytics.getAnalyticsData)
// Antes que nada más bajo /analytics: serie mensual para el gráfico + pregunta libre a GA4
router.get('/projects/:id/analytics/monthly',              analytics.getMonthlySeries)
router.post('/projects/:id/analytics/ask',                 analytics.askAnalyticsQuestion)
router.get('/projects/:id/ads',                            analytics.getAdsData)
router.get('/projects/:id/ai-traffic',                     analytics.getAiTrafficData)
router.get('/projects/:id/search-console',                 searchConsole.getSearchConsoleData)
router.get('/projects/:id/search-console/query-pages',     searchConsole.getQueryPages)
router.get('/projects/:id/search-console/sites',           searchConsole.getSearchConsoleSites)
router.get('/projects/:id/health-score',                   healthScore.getHealthScore)

// Meta Ads
router.get('/projects/:id/meta-ads',           metaAds.getMetaAdsData)
router.post('/projects/:id/meta-ads/advisor',  adsAdvisor.runMetaAdvisor)

// Google Ads
router.get('/projects/:id/google-ads',           googleAds.getGoogleAdsData)
router.post('/projects/:id/google-ads/advisor',  adsAdvisor.runGoogleAdvisor)

// ChatGPT Ads (OpenAI Advertiser API) — la conexión es por API key, sin OAuth,
// así que no hay auth-url ni callback: sólo el connect-token de más arriba.
router.get('/projects/:id/chatgpt-ads',           chatgptAds.getChatgptAdsData)
router.post('/projects/:id/chatgpt-ads/advisor',  adsAdvisor.runChatgptAdvisor)

// Instagram
router.get('/projects/:id/instagram/snapshots',  instagram.getSnapshots)
router.post('/projects/:id/instagram/snapshots', instagram.saveSnapshot)
router.delete('/projects/:id/instagram/snapshots/:month', instagram.deleteSnapshot)
router.get('/projects/:id/instagram/followers',  instagram.getFollowerLog)
router.post('/projects/:id/instagram/scrape/refresh', instagram.refreshScrape)
router.get('/projects/:id/instagram/scrape-debug',    instagram.scrapeDebug)
router.get('/projects/:id/instagram/stories',    instagram.getStories)
router.post('/projects/:id/instagram/stories/capture', instagram.captureStories)
router.get('/projects/:id/instagram',            instagram.getMetrics)

// Competidores (RRSS) — scraping de cuentas de la competencia
router.get('/projects/:id/competitors',                  competitors.listCompetitors)
router.post('/projects/:id/competitors',                 competitors.addCompetitor)
router.get('/projects/:id/competitors/:cid/history',     competitors.getCompetitorHistory)
router.post('/projects/:id/competitors/:cid/refresh',    competitors.refreshCompetitor)
router.delete('/projects/:id/competitors/:cid',          competitors.deleteCompetitor)

// TikTok
router.get('/integrations/tiktok/auth-url',              tiktokIntegrations.getTikTokAuthUrl)
router.get('/projects/:id/tiktok/snapshots',              tiktok.getSnapshots)
router.post('/projects/:id/tiktok/snapshots',             tiktok.saveSnapshot)
router.delete('/projects/:id/tiktok/snapshots/:month',    tiktok.deleteSnapshot)
router.get('/projects/:id/tiktok/followers',              tiktok.getFollowerLog)
router.get('/projects/:id/tiktok',                        tiktok.getMetrics)

// YouTube (usa el OAuth de Google con type=google_youtube)
router.get('/projects/:id/youtube/snapshots',             youtube.getSnapshots)
router.post('/projects/:id/youtube/snapshots',            youtube.saveSnapshot)
router.delete('/projects/:id/youtube/snapshots/:month',   youtube.deleteSnapshot)
router.get('/projects/:id/youtube/followers',             youtube.getFollowerLog)
router.get('/projects/:id/youtube/data-purge',            youtube.getDataPurge)
router.get('/projects/:id/youtube',                       youtube.getMetrics)

// LinkedIn
router.get('/integrations/linkedin/auth-url',            linkedinIntegrations.getLinkedinAuthUrl)
router.post('/projects/:id/integrations/linkedin/connect-scrape', linkedin.connectScrape)
router.get('/projects/:id/linkedin/orgs',                linkedin.listOrganizations)
router.get('/projects/:id/linkedin/snapshots',           linkedin.getSnapshots)
router.post('/projects/:id/linkedin/snapshots',          linkedin.saveSnapshot)
router.delete('/projects/:id/linkedin/snapshots/:month', linkedin.deleteSnapshot)
router.get('/projects/:id/linkedin/followers',           linkedin.getFollowerLog)
router.post('/projects/:id/linkedin/scrape/refresh',     linkedin.refreshScrape)
router.get('/projects/:id/linkedin/scrape-debug',        linkedin.scrapeDebug)
router.get('/projects/:id/linkedin',                     linkedin.getMetrics)

// Facebook (Páginas)
router.get('/integrations/facebook/auth-url',            metaIntegrations.getFacebookAuthUrl)
router.post('/projects/:id/integrations/facebook/connect-token',  metaIntegrations.connectFacebookToken)
router.post('/projects/:id/integrations/facebook/connect-scrape', facebook.connectScrape)
router.get('/projects/:id/facebook/snapshots',           facebook.getSnapshots)
router.post('/projects/:id/facebook/snapshots',          facebook.saveSnapshot)
router.delete('/projects/:id/facebook/snapshots/:month', facebook.deleteSnapshot)
router.get('/projects/:id/facebook/followers',           facebook.getFollowerLog)
router.post('/projects/:id/facebook/scrape/refresh',     facebook.refreshScrape)
router.get('/projects/:id/facebook/scrape-debug',        facebook.scrapeDebug)
router.get('/projects/:id/facebook/insights-debug',      facebook.insightsDebug)
router.get('/projects/:id/facebook',                     facebook.getMetrics)

// RRSS Advisor (IA) — una ruta parametrizada para las 5 redes (instagram/tiktok/linkedin/facebook/youtube)
router.post('/projects/:id/rrss/:platform/advisor',      rrssAdvisor.run)

// Snapshots mensuales + Insights IA
router.get('/projects/:id/snapshots',             analyticsSnapshot.getSnapshot)
router.post('/projects/:id/snapshots',            analyticsSnapshot.saveSnapshot)
router.get('/projects/:id/insights/:month',       analyticsSnapshot.getInsight)
router.post('/projects/:id/insights/:month',      analyticsSnapshot.createInsight)

// PageSpeed Insights
router.post('/projects/:id/pagespeed',            pageSpeed.runAnalysis)
router.get('/projects/:id/pagespeed',             pageSpeed.listResults)
// Antes de la ruta con :resultId, o "urls" entraría como un id.
router.get('/projects/:id/pagespeed/urls',        pageSpeed.listUrls)
router.get('/projects/:id/pagespeed/:resultId',   pageSpeed.getResult)

// Informes mensuales
router.get('/projects/:id/reports',                                            monthlyReport.listReports)
router.get('/projects/:id/report-sections',                                    monthlyReport.getSectionsStatus)
router.get('/projects/:id/report-sections-config',                             monthlyReport.getReportSectionsConfig)
router.patch('/projects/:id/report-sections-config',                           monthlyReport.updateReportSectionsConfig)
router.get('/projects/:id/reports/:month',                                     monthlyReport.getReport)
router.patch('/projects/:id/reports/:month',                                   monthlyReport.updateReport)
router.post('/projects/:id/reports/:month/check-readiness',                    monthlyReport.getGenerationReadiness)
router.post('/projects/:id/reports/:month/regenerate',                         monthlyReport.regenerateReport)
router.get('/projects/:id/reports/:month/generation-log',                      monthlyReport.getGenerationLog)
router.patch('/projects/:id/reports/:month/status',                            monthlyReport.setReportStatus)
router.post('/projects/:id/reports/:month/notify',                             monthlyReport.notifyReportPublished)
router.patch('/projects/:id/reports/:month/sections',                          monthlyReport.removeReportSections)
router.get('/projects/:id/reports/:month/pdf',                                 monthlyReport.downloadReportPdf)

// Objetivos de marketing (estructurados, persistentes por proyecto)
router.get('/projects/:id/objectives/progress',   objectives.getObjectivesProgress)
router.get('/projects/:id/objectives',            objectives.listObjectives)
router.post('/projects/:id/objectives',           objectives.createObjective)
router.patch('/projects/:id/objectives/:oid',     objectives.updateObjective)
router.delete('/projects/:id/objectives/:oid',    objectives.deleteObjective)

// Canibalización SEO
router.post('/projects/:id/cannibal',                     cannibalization.runAnalysis)
router.get('/projects/:id/cannibal',                      cannibalization.listReports)
router.get('/projects/:id/cannibal/brand-terms',          cannibalization.getBrandTerms)
router.put('/projects/:id/cannibal/brand-terms',          cannibalization.setBrandTerms)
router.get('/projects/:id/cannibal/protected-urls',       cannibalization.getProtectedUrls)
router.put('/projects/:id/cannibal/protected-urls',       cannibalization.setProtectedUrls)
// Antes de /:rid, que si no se come "resolutions" como id de reporte.
router.get('/projects/:id/cannibal/resolutions',          cannibalization.listResolutions)
router.post('/projects/:id/cannibal/resolutions',         cannibalization.resolveConflict)
router.delete('/projects/:id/cannibal/resolutions/:rid',  cannibalization.unresolveConflict)
router.get('/projects/:id/cannibal/:rid',                 cannibalization.getReport)
router.delete('/projects/:id/cannibal/:rid',              cannibalization.deleteReport)

// SEO — Snapshots mensuales + Análisis IA (Google Search Console)
router.get('/projects/:id/seo/snapshot/:month',  searchConsole.getSeoSnapshot)
router.post('/projects/:id/seo/snapshots',        searchConsole.saveSeoSnapshot)
router.get('/projects/:id/seo/ai-insights',       searchConsole.getSeoAiInsights)
router.post('/projects/:id/seo/ai-insights',      searchConsole.createSeoAiInsights)

// SEO — Domain Rating (Ahrefs, endpoint free sin API key)
router.get('/projects/:id/domain-rating',          searchConsole.getDomainRating)
router.post('/projects/:id/domain-rating/refresh', searchConsole.refreshDomainRating)

// SEO — Oportunidades (striking distance, CTR bajo, content decay) + Plan de acción
router.get('/projects/:id/seo/opportunities', seoOpportunities.getOpportunities)
router.get('/projects/:id/seo/action-plan',   seoOpportunities.getActionPlan)

// Panel "Hoy" — pendientes accionables cross-área (SEO, Objetivos, Contenido, Ads Advisor)
router.get('/projects/:id/pending', marketingPending.getProjectPending)
router.post('/projects/:id/pending/dismiss',         marketingPending.dismiss)
router.post('/projects/:id/pending/snooze',           marketingPending.snooze)
router.get('/projects/:id/pending/dismissed',         marketingPending.listDismissed)
router.delete('/projects/:id/pending/dismissed/:did', marketingPending.undismiss)

// SEO — Content Brief (generador de briefs de contenido con IA + SERP)
router.get('/projects/:id/content-briefs',           contentBrief.listContentBriefs)
router.post('/projects/:id/content-briefs',          contentBrief.createContentBrief)
router.get('/projects/:id/content-briefs/:briefId',  contentBrief.getContentBrief)
router.delete('/projects/:id/content-briefs/:briefId', contentBrief.deleteContentBrief)

// SEO — Auditoría On-Page (crawler multi-página + enlazado interno, async)
router.post('/projects/:id/onpage/audit',              onPageAudit.runAudit)
router.get('/projects/:id/onpage/audits',              onPageAudit.listAudits)
router.get('/projects/:id/onpage/audits/:auditId',     onPageAudit.getAudit)
router.delete('/projects/:id/onpage/audits/:auditId',  onPageAudit.deleteAudit)

// GEO de un competidor — su sitio por el mismo motor y la comparación con el propio
router.post('/projects/:id/geo/competitor-audits',              geoCompetitor.runCompetitorAudit)
router.get('/projects/:id/geo/competitor-audits',               geoCompetitor.listCompetitorAudits)
router.get('/projects/:id/geo/competitor-audits/:auditId',      geoCompetitor.getCompetitorAudit)
router.delete('/projects/:id/geo/competitor-audits/:auditId',   geoCompetitor.deleteCompetitorAudit)

router.get('/projects/:id/visibility/prompts',                     geoVisibility.listPrompts)
router.post('/projects/:id/visibility/prompts',                    geoVisibility.createPrompt)
router.patch('/projects/:id/visibility/prompts/:promptId',         geoVisibility.updatePrompt)
router.delete('/projects/:id/visibility/prompts/:promptId',        geoVisibility.deletePrompt)
router.get('/projects/:id/visibility/competitors',                 geoVisibility.listCompetitors)
router.post('/projects/:id/visibility/competitors',                geoVisibility.createCompetitor)
router.delete('/projects/:id/visibility/competitors/:competitorId', geoVisibility.deleteCompetitor)
router.post('/projects/:id/visibility/runs',                       geoVisibility.runCheck)
router.get('/projects/:id/visibility/runs',                        geoVisibility.listRuns)
router.get('/projects/:id/visibility/runs/:runId',                 geoVisibility.getRun)
router.delete('/projects/:id/visibility/runs/:runId',              geoVisibility.deleteRun)

// SEO — Content Gap (vs competidores del SERP, async)
router.post('/projects/:id/content-gap',             contentGap.runGap)
router.get('/projects/:id/content-gaps',             contentGap.listGaps)
router.get('/projects/:id/content-gaps/:gapId',      contentGap.getGap)
router.delete('/projects/:id/content-gaps/:gapId',   contentGap.deleteGap)

// SEO — Inventario del blog (Contenido SEO → Inventario del blog). Cada nota es
// una pieza de Contenido con URL publicada, medida contra Search Console; ver
// controllers/blogSeo.controller.js. Pide lo de Marketing, no lo de Contenido.
router.get('/projects/:id/blog/inventory',                   blogSeo.getInventory)
router.post('/projects/:id/blog/refresh',                    blogSeo.refreshSeo)
router.post('/projects/:id/blog/import',                     blogSeo.importFromSite)
router.get('/projects/:id/blog/pieces',                      blogSeo.searchPieces)
router.get('/projects/:id/blog/notes/:pid',                  blogSeo.getNote)
router.patch('/projects/:id/blog/notes/:pid',                blogSeo.updateNote)
router.post('/projects/:id/blog/notes/:pid/translations',    blogSeo.linkTranslation)
router.delete('/projects/:id/blog/notes/:pid/translations',  blogSeo.unlinkTranslation)
router.post('/projects/:id/blog/notes/:pid/alerts/dismiss',        blogSeo.dismissAlert)
router.delete('/projects/:id/blog/notes/:pid/alerts/:code/dismiss', blogSeo.restoreAlert)

// SEO — Enlaces (backlinks). El perfil entra por carga manual, por un agente vía
// MCP o por un CSV de Ahrefs/Semrush/Search Console; el verificador propio es el
// que después vigila si cada enlace sigue vivo.
//
// OJO con el orden: las estáticas van ANTES de /:blId, o `profile` y `prospects`
// caen en el handler de un id.
router.post('/projects/:id/backlinks/import',           backlinks.importCsv)
router.post('/projects/:id/backlinks/verify',           backlinks.runVerify)
router.get('/projects/:id/backlinks/jobs',              backlinks.listJobs)
router.get('/projects/:id/backlinks/jobs/:jobId',       backlinks.getJob)
router.post('/projects/:id/backlinks/profile/readings', backlinks.createReading)
router.get('/projects/:id/backlinks/profile',           backlinks.getProfile)

// Competencia y oportunidades son el MISMO recurso: una oportunidad es un
// prospecto `conseguible` que todavía no tenemos, y su vista es este endpoint con
// otro filtro y otro orden.
router.get('/projects/:id/backlinks/prospects',          prospects.list)
router.post('/projects/:id/backlinks/prospects',         prospects.create)
router.post('/projects/:id/backlinks/prospects/classify', prospects.classify)
router.post('/projects/:id/backlinks/prospects/:pid/promote', prospects.promote)
router.patch('/projects/:id/backlinks/prospects/:pid',   prospects.update)
router.delete('/projects/:id/backlinks/prospects/:pid',  prospects.remove)
router.get('/projects/:id/backlinks',                   backlinks.list)
router.post('/projects/:id/backlinks',                  backlinks.create)
router.get('/projects/:id/backlinks/:blId/checks',      backlinks.listChecks)
router.patch('/projects/:id/backlinks/:blId',           backlinks.update)
router.delete('/projects/:id/backlinks/:blId',          backlinks.remove)

// Keywords Tracking — rutas estáticas ANTES de las dinámicas /:kwId
router.get('/projects/:id/keywords/suggest',              keywords.suggestKeywords)
router.get('/projects/:id/keywords/heatmap',              keywords.getHeatmap)
router.get('/projects/:id/keywords/history-batch',        keywords.getHistoryBatch)
router.get('/projects/:id/keywords/serp-batch',           keywords.getSerpBatch)
router.get('/projects/:id/keywords',                      keywords.listKeywords)
router.post('/projects/:id/keywords',                     keywords.addKeyword)
router.delete('/projects/:id/keywords/:kwId',             keywords.removeKeyword)
router.get('/projects/:id/keywords/:kwId/history',        keywords.getHistory)
router.post('/projects/:id/keywords/:kwId/analysis',      keywords.generateAnalysis)
router.get('/projects/:id/keywords/:kwId/serp',           keywords.getSerpSnapshot)
router.post('/projects/:id/keywords/:kwId/serp/refresh',  keywords.refreshSerpSnapshot)

// Ads Snapshots por proyecto
router.post('/projects/:id/ads-snapshots',  adsSnapshot.saveSnapshot)
router.get('/projects/:id/ads-snapshots',   adsSnapshot.listSnapshots)

// Refresco masivo de fuentes (GA4, Search Console, Domain Rating, Keywords, RRSS,
// Ads, PageSpeed) — un proyecto puntual (body) o todos los activos del workspace,
// async con polling (mismo patrón que GeoAudit). projectId viaja en el body, no en
// la URL, por eso NO cuelga de '/projects/:id' (ese prefijo exige un :id siempre).
router.post('/refresh',            marketingRefresh.startRefresh)
router.get('/refresh/:jobId',      marketingRefresh.getRefreshStatus)

// Vistas cross-proyecto (sin proyecto seleccionado)
router.get('/summary/analytics',   summary.getAnalyticsSummary)
router.post('/summary/analytics/refresh', summary.refreshAnalyticsSummary)
router.get('/summary/performance', summary.getPerformanceSummary)
router.get('/summary/instagram',   summary.getInstagramSummary)
router.get('/summary/tiktok',      summary.getTikTokSummary)
router.get('/summary/youtube',     summary.getYouTubeSummary)
router.get('/summary/linkedin',    summary.getLinkedinSummary)
router.get('/summary/facebook',    summary.getFacebookSummary)
router.post('/summary/rrss/:platform/refresh', summary.refreshRrssSummary)
router.get('/summary/ads',         summary.getAdsSummary)
router.get('/summary/ads-live',    summary.getAdsSummaryLive)
router.get('/summary/reports',     summary.getReportsSummary)
router.get('/summary/reports-stats', summary.getReportsStats)
router.get('/summary/objectives-live', summary.getLiveObjectivesSummary)
router.get('/summary/seo',         summary.getSeoSummary)
router.get('/summary/pending',     marketingPending.getWorkspacePending)
router.get('/summary/mailing',     requireFeatureFlag('mailing'), require('../controllers/mailing/summary.controller').getMailingSummary)

module.exports = router
