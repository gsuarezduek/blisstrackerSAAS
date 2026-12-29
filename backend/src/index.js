require('dotenv').config()
// Monitoreo de errores (Sentry), apagado sin SENTRY_DSN. Lo primero, para que
// también reporte lo que falle al arrancar. Ver lib/monitoring.js.
require('./lib/monitoring').initMonitoring()

const REQUIRED_ENV = [
  'DATABASE_URL',
  'JWT_SECRET',
  'RESEND_API_KEY',
  'EMAIL_FROM',
  'APP_DOMAIN',
  'ANTHROPIC_API_KEY',
  'ENCRYPTION_KEY',
]
const missing = REQUIRED_ENV.filter(k => !process.env[k])
if (missing.length) {
  console.error(`[startup] Variables de entorno faltantes: ${missing.join(', ')}`)
  process.exit(1)
}

const app = require('./app')
const prisma = require('./lib/prisma')
const { FEATURE_FLAGS } = require('./config/featureFlags')
const { PLATFORM_SETTINGS } = require('./config/platformSettings')
const { DEFAULT_TZ } = require('./utils/dates')
const { initSocket } = require('./lib/socket')
const { initCollabServer, shutdownCollabServer } = require('./lib/collab/hocuspocusServer')
const { sweepStaleJobs } = require('./lib/staleJobs')

const PORT = process.env.PORT || 3001
const server = app.listen(PORT, async () => {
  console.log(`Server running on port ${PORT}`)
  initSocket(server)
  console.log('[Socket.IO] Inicializado — chat en tiempo real activo.')
  initCollabServer(server)
  console.log('[Collab] Hocuspocus inicializado — edición colaborativa en /collab.')
  // Sincronizar catálogo de feature flags — upsert para que siempre existan en DB.
  // Los flags "module" (estables) quedan forzados enabledGlobally=true en cada
  // arranque — no se gestionan a mano desde SuperAdmin → Feature Flags (esa
  // pantalla filtra solo stage='testing'; ver SuperAdmin → Módulos para los otros).
  for (const { key, name, description, stage } of FEATURE_FLAGS) {
    const moduleData = stage === 'module' ? { enabledGlobally: true } : {}
    await prisma.featureFlag.upsert({
      where:  { key },
      update: { name, description, stage, ...moduleData },
      create: { key, name, description, stage, ...moduleData },
    }).catch(err => console.error(`[FeatureFlags] Error sync '${key}':`, err.message))
  }
  console.log(`[FeatureFlags] ${FEATURE_FLAGS.length} flag(s) sincronizado(s).`)

  // Sincronizar catálogo de platform settings — solo CREA si no existe.
  // Nunca pisar `value` en update: si el SuperAdmin cambió un valor, no queremos resetearlo al reiniciar.
  for (const setting of PLATFORM_SETTINGS) {
    await prisma.platformSetting.upsert({
      where:  { key: setting.key },
      create: { key: setting.key, value: { value: setting.default }, description: setting.help },
      update: { description: setting.help },
    }).catch(err => console.error(`[PlatformSettings] Error sync '${setting.key}':`, err.message))
  }
  console.log(`[PlatformSettings] ${PLATFORM_SETTINGS.length} setting(s) sincronizado(s).`)

  // Trabajos colgados (auditoría 8.4): lo que un reinicio anterior dejó en curso.
  await sweepStaleJobs().catch(err => console.error('[StaleJobs] Error al arrancar:', err.message))
})

// Cierre ordenado: Railway manda SIGTERM en cada deploy. Orden, topes y por qué en
// lib/gracefulShutdown.js. `exitCode` 1 para un cierre por error (uncaughtException):
// así Railway reinicia.
const cronModule = require('node-cron')
const { stopAcceptingCrons, releaseAllLeases } = require('./lib/cronLock')
const shutdown = require('./lib/gracefulShutdown').createShutdown({
  server,
  stopCrons: () => {
    stopAcceptingCrons()
    for (const task of cronModule.getTasks().values()) task.stop()
  },
  closeCollab: shutdownCollabServer,
  closeSockets: require('./lib/socket').closeSocketServer,
  releaseLeases: releaseAllLeases,
  disconnectDb: () => prisma.$disconnect(),
  flushMonitoring: () => require('./lib/monitoring').flushMonitoring(),
})
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT',  () => shutdown('SIGINT'))
require('./lib/processHandlers').installProcessHandlers({ shutdown })

const cron = require('node-cron')
const { runCron } = require('./lib/cronLock')
const { autoPauseAll } = require('./lib/taskClose')
const { sendAllWeeklyReports }          = require('./services/weeklyReport.service')
const { updateAllMemories }             = require('./services/insightMemory.service')
const { saveAllPreviousMonthSnapshots, refreshAllCurrentMonthSnapshots } = require('./services/analyticsSnapshot.service')
const { runAllMonthlyPageSpeed }        = require('./services/pageSpeed.service')
const { saveAllKeywordRankings, saveCurrentMonthKeywordRankings } = require('./services/keywordTracking.service')
const { verifyAllProjects } = require('./services/backlinkVerifier.service')
const { saveAllBacklinkSnapshots } = require('./services/backlinkSnapshot.service')
const { captureAllSerpSnapshots } = require('./services/serpApi.service')
const { runAllMonthlyGeoAudits }           = require('./services/geoAudit.service')
const { saveAllMonthlyInstagramSnapshots } = require('./services/instagramSnapshot.service')
const { captureAllStories }                = require('./services/instagramStories.service')
const { saveAllMonthlyTikTokSnapshots }    = require('./services/tiktokSnapshot.service')
const { saveAllMonthlyYouTubeSnapshots }   = require('./services/youtubeSnapshot.service')
const { saveAllMonthlyLinkedinSnapshots }  = require('./services/linkedinSnapshot.service')
const { saveAllMonthlyFacebookSnapshots }  = require('./services/facebookSnapshot.service')
const { saveAllSearchConsoleSnapshots }   = require('./services/searchConsoleSnapshot.service')
const { refreshAllDomainRatings }         = require('./services/ahrefs.service')
const { checkAndSendAllSeoAlerts }        = require('./services/seoAlerts.service')
const { saveAllAdsSnapshots }             = require('./services/adsSnapshot.service')
const { runWeeklyAdsAdvisor }             = require('./services/adsAdvisor.service')
const { runWeeklyRrssAdvisor }            = require('./services/rrssAdvisor.service')
const { saveAllMonthlyCompetitorSnapshots } = require('./services/competitorSnapshot.service')
const { saveAllPreviousMonthSnapshots: saveAllPrevRrhhMetrics } = require('./services/rrhhMetricSnapshot.service')
const { saveAllPreviousMonthSnapshots: saveAllPrevPeopleAnalyzer } = require('./services/peopleAnalyzerSnapshot.service')
const { freezeLastMonthSnapshot: freezeLastMonthStorageSnapshot } = require('./services/platformStorageSnapshot.service')
const { sendAllProductivityDigests } = require('./services/productivityDigest.service')
const { sendAllMarketingDigests }    = require('./services/marketingDigest.service')

// La exclusión mutua (dentro del proceso y ENTRE instancias/réplicas) la maneja
// `runCron(name, ttlMs, fn)` vía una lease en DB (ver lib/cronLock.js). El TTL de
// cada job debe superar su duración máxima esperada.

// Cron: resumen semanal — viernes 00:01 hora Buenos Aires (se envía en baches, todos lo reciben a primera hora)
cron.schedule('1 0 * * 5', () => runCron('weeklyReport', 2 * 60 * 60 * 1000, async () => {
  console.log('[WeeklyReport] Iniciando envío automático (viernes 00:01 ART)...')
  await sendAllWeeklyReports()
}), { timezone: DEFAULT_TZ })

// Cron: actualizar memoria de insights — sábados 00:00 hora Buenos Aires
cron.schedule('0 0 * * 6', () => runCron('insightMemory', 2 * 60 * 60 * 1000, async () => {
  console.log('[InsightMemory] Iniciando actualización semanal (sábado 00:00 ART)...')
  await updateAllMemories()
}), { timezone: DEFAULT_TZ })

// (Los jobs mensuales del día 1° — GEO, GA4, GSC, PageSpeed, keywords, RRSS, Ads, competidores,
// RRHH — corren en una única cadena secuencial `MONTHLY_CHAIN`, definida más abajo, en vez de
// como crons sueltos a distintos horarios que podían solaparse entre sí.)

// Cron: actualizar rankings del mes actual — lunes 06:00 ART (semanal, upsert)
cron.schedule('0 6 * * 1', () => runCron('keywordWeekly', 60 * 60 * 1000, async () => {
  console.log('[KeywordTracking] Iniciando actualización semanal de rankings del mes actual...')
  try { await saveCurrentMonthKeywordRankings() }
  catch (err) { console.error('[KeywordTracking] Error en cron semanal:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: refrescar snapshots GA4 del mes en curso — lunes 06:15 ART (semanal, upsert).
// Mantiene la lista cross-proyecto (Marketing → Web) al día durante el mes en curso y
// evita que un proyecto recién conectado quede en "sin datos" hasta el 1° del mes.
cron.schedule('15 6 * * 1', () => runCron('analyticsWeekly', 60 * 60 * 1000, async () => {
  console.log('[AnalyticsSnapshot] Iniciando refresco semanal de snapshots del mes en curso...')
  try { await refreshAllCurrentMonthSnapshots() }
  catch (err) { console.error('[AnalyticsSnapshot] Error en cron semanal:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: capturar SERP snapshots — día 2 del mes, 06:30 ART. **MENSUAL y no semanal**: es
// el único consumidor automático de SerpAPI y gasta una búsqueda por cada keyword trackeada
// de cada proyecto en cada corrida, así que semanal multiplicaba por ~4,3 el gasto del mes
// para responder la misma pregunta. El seguimiento de posición mes a mes ya lo lleva
// `KeywordRanking` con datos de Search Console, que es gratis; lo que agrega este snapshot
// es la foto de alrededor de esa posición (features del SERP, top-10 de competidores, People
// Also Ask), y eso se mueve en escala de meses, no de semanas. Quien necesite el dato de hoy
// lo tiene en el botón de la vista de Keywords, que captura on demand.
// Día 2 y no 1: la cadena mensual arranca a la 01:00 del 1° con una lease de 6 h, así que a
// la mañana del 1° todavía puede estar corriendo y las dos competirían por el mismo proceso.
cron.schedule('30 6 2 * *', () => runCron('serpSnapshot', 60 * 60 * 1000, async () => {
  console.log('[SerpAPI] Iniciando captura mensual de SERP snapshots...')
  try { await captureAllSerpSnapshots() }
  catch (err) { console.error('[SerpAPI] Error en cron mensual:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: verificar los backlinks cargados — lunes 06:45 ART (último slot de la ventana
// semanal de Marketing; el de las 06:30 lo liberó SERP al pasar a mensual). SEMANAL y no
// diario a propósito: un backlink muere en escala de meses, y diario serían 7x los
// requests a sitios de terceros por la misma información — con
// nuestro UA identificable, ser un crawler educado importa. Cron propio y no sumado al
// de keywords: ese tiene su lock y su upsert mensual, y un verificador lento retrasaría
// los rankings. El tope es 100 enlaces por proyecto por corrida (round-robin por
// `lastCheckedAt`), así un proyecto de 400 se cubre en 4 semanas.
cron.schedule('45 6 * * 1', () => runCron('backlinkVerify', 60 * 60 * 1000, async () => {
  console.log('[BacklinkVerifier] Iniciando verificación semanal de backlinks...')
  try { await verifyAllProjects() }
  catch (err) { console.error('[BacklinkVerifier] Error en cron semanal:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: análisis automático de Ads Advisor (Meta/Google, IA) — lunes 09:00 ART. Corre
// generateAdsAdvisor() para todo proyecto con integración de ads activa, en workspaces
// con Marketing habilitado y el toggle adsAdvisorAutoEnabled prendido (opt-out).
cron.schedule('0 9 * * 1', () => runCron('adsAdvisorWeekly', 30 * 60 * 1000, async () => {
  console.log('[AdsAdvisorWeekly] Iniciando análisis semanal de Ads Advisor...')
  try { await runWeeklyAdsAdvisor() }
  catch (err) { console.error('[AdsAdvisorWeekly] Error:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: análisis automático de RRSS Advisor (IA) — lunes 09:20 ART. Corre
// generateRrssAdvisor() para todo proyecto con alguna red social conectada, en
// workspaces con Marketing habilitado y el toggle rrssAdvisorAutoEnabled prendido.
cron.schedule('20 9 * * 1', () => runCron('rrssAdvisorWeekly', 30 * 60 * 1000, async () => {
  console.log('[RrssAdvisorWeekly] Iniciando análisis semanal de RRSS Advisor...')
  try { await runWeeklyRrssAdvisor() }
  catch (err) { console.error('[RrssAdvisorWeekly] Error:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: limpieza semanal de tablas de crecimiento ilimitado — domingos 03:00 hora Buenos Aires
const { runWeeklyCleanup } = require('./services/cleanup.service')
cron.schedule('0 3 * * 0', () => runCron('weeklyCleanup', 30 * 60 * 1000, async () => {
  try {
    const result = await runWeeklyCleanup()
    const totals = Object.entries(result)
      .filter(([, count]) => count > 0)
      .map(([table, count]) => `${count} ${table}`)
    console.log(totals.length
      ? `[WeeklyCleanup] Eliminados: ${totals.join(', ')}`
      : '[WeeklyCleanup] Nada que limpiar.'
    )
  } catch (err) {
    console.error('[WeeklyCleanup] Error en limpieza semanal:', err.message)
  }
}), { timezone: DEFAULT_TZ })

// Cron: PDFs de resúmenes de tarjeta (Finanzas) con más de un año — diario a 04:30 ART.
// Borra solo el archivo de R2; los movimientos importados quedan.
const { purgeExpiredStatementFiles } = require('./controllers/finanzas/cardStatements.controller')
cron.schedule('30 4 * * *', () => runCron('cardStatementPurge', 10 * 60 * 1000, async () => {
  try {
    const n = await purgeExpiredStatementFiles()
    if (n) console.log(`[CardStatementPurge] ${n} PDFs vencidos borrados`)
  } catch (err) {
    console.error('[CardStatementPurge] Error:', err.message)
  }
}), { timezone: DEFAULT_TZ })

// Cron: email lifecycle del trial — diario a 09:00 ART (días 3, 7, 12, 13)
const { runTrialLifecycle } = require('./services/trialLifecycle.service')
cron.schedule('0 9 * * *', () => runCron('trialLifecycle', 30 * 60 * 1000, async () => {
  try {
    const result = await runTrialLifecycle()
    console.log(`[TrialLifecycle] ${result.workspacesChecked} workspace(s) revisado(s), ${result.emailsSent} email(s) enviado(s).`)
  } catch (err) {
    console.error('[TrialLifecycle] Error:', err.message)
  }
}), { timezone: DEFAULT_TZ })

// Cron: auto-pausar tareas EN CURSO al final del día — medianoche hora Buenos Aires
cron.schedule('0 0 * * *', () => runCron('autoPause', 10 * 60 * 1000, async () => {
  console.log('[AutoPause] Pausando tareas en curso al cierre del día...')
  try {
    const { count } = await autoPauseAll(require('./lib/prisma'))
    console.log(count > 0 ? `[AutoPause] ${count} tarea(s) pausada(s).` : '[AutoPause] Sin tareas activas.')
  } catch (err) {
    console.error('[AutoPause] Error al pausar tareas:', err.message)
  }
}), { timezone: DEFAULT_TZ })

// Cron: reconciliar tier de billing (free tier ⇄ past_due) — diariamente 03:00 ART.
// Aplica la regla "hasta N usuarios gratis": trials vencidos con ≤ límite pasan a
// plan Gratis (active); los que superan el límite quedan en past_due. También
// rescata workspaces past_due que ahora califican para gratis (ej: bajaron usuarios
// o se subió el límite desde SuperAdmin).
cron.schedule('0 3 * * *', () => runCron('billingTier', 30 * 60 * 1000, async () => {
  try {
    const { reconcileWorkspaceTier } = require('./services/billingTier.service')
    const now = new Date()
    const candidates = await prisma.workspace.findMany({
      where: {
        billingExempt: false,
        OR: [
          { status: 'trialing', trialEndsAt: { lt: now } },
          { status: 'past_due' },
          { status: 'active' }, // re-evaluar gratis por si bajaron usuarios o cambió el límite
          { status: 'cancelled' }, // Pro que terminó → Gratis (las cancelaciones manuales se saltean)
        ],
      },
      select: { id: true },
    })
    for (const w of candidates) {
      try { await reconcileWorkspaceTier(w.id) }
      catch (e) { console.error(`[BillingTier] Error reconciliando workspace ${w.id}:`, e.message) }
    }
    console.log(`[BillingTier] Reconciliados ${candidates.length} workspace(s).`)
  } catch (err) {
    console.error('[BillingTier] Error en cron de reconciliación de tiers:', err.message)
  }
}), { timezone: DEFAULT_TZ })

// Conciliación con Stripe: alinea la base con lo que Stripe cobra (estado, suscripción
// vigente, seats) y avisa al SuperAdmin de lo que no es seguro tocar solo (cobro doble,
// suscripción sin workspace, seats distintos). Después de billingTier. Ver
// services/stripeReconcile.service.js.
cron.schedule('0 4 * * *', () => runCron('stripeReconcile', 30 * 60 * 1000, async () => {
  try {
    const { reconcileStripeBilling } = require('./services/stripeReconcile.service')
    await reconcileStripeBilling()
  } catch (err) {
    console.error('[StripeReconcile] Error en la conciliación con Stripe:', err.message)
  }
}), { timezone: DEFAULT_TZ })

// Cron: capturar stories de Instagram — cada 6 horas.
// Las stories viven 24h y no tienen histórico en la API, así que hay que leerlas
// antes de que expiren. Corriendo cada 6h vemos toda story y refinamos sus insights
// (que crecen mientras está viva) hasta 4 veces. La agregación mensual del informe
// lee de InstagramStory (ya persistido).
cron.schedule('0 */6 * * *', () => runCron('storiesCapture', 30 * 60 * 1000, async () => {
  try { await captureAllStories() }
  catch (err) { console.error('[InstagramStories] Error en cron:', err.message) }
}), { timezone: DEFAULT_TZ })

// ── Cadena mensual de snapshots — 1° del mes 01:00 ART ─────────────────────────
// Corre TODOS los jobs pesados del día 1° de forma SECUENCIAL (uno arranca al terminar el
// anterior → no se solapan entre sí) y cada uno aislado en su try/catch (un fallo no corta
// la cadena). Orden: web/SEO → RRSS/Ads/RRHH. Todos capturan datos del mes ya cerrado, así
// quedan listos a la mañana del 1° (el informe on-demand `/report/:token` lee estos snapshots).
// El informe mensual por email (legacy) fue deprecado.
// A ~100 workspaces: migrar a worker process + cola (ver "Deuda técnica" en CLAUDE.md).
const MONTHLY_CHAIN = [
  ['GeoAudit',           runAllMonthlyGeoAudits],
  ['AnalyticsSnapshot',  saveAllPreviousMonthSnapshots],
  ['SeoSnapshot+DR',     async () => { await saveAllSearchConsoleSnapshots(); await refreshAllDomainRatings() }],
  ['PageSpeed',          runAllMonthlyPageSpeed],
  ['KeywordRankings',    saveAllKeywordRankings],
  ['InstagramSnapshot',  saveAllMonthlyInstagramSnapshots],
  ['TikTokSnapshot',     saveAllMonthlyTikTokSnapshots],
  ['YouTubeSnapshot',    saveAllMonthlyYouTubeSnapshots],
  // Después del snapshot del mes: confirma la autorización contra Google y refresca
  // títulos/miniaturas guardados (las políticas de YouTube piden ambas cosas cada 30
  // días; la otra corrida es el día 15, cron 'youtubeRefreshMid').
  ['YouTubeRefresh',     async () => { await require('./services/youtubeRetention.service').refreshYouTubeData() }],
  ['LinkedinSnapshot',   saveAllMonthlyLinkedinSnapshots],
  ['FacebookSnapshot',   saveAllMonthlyFacebookSnapshots],
  ['AdsSnapshot',        saveAllAdsSnapshots],
  ['CompetitorSnapshot', saveAllMonthlyCompetitorSnapshots],
  ['RrhhMetricSnapshot', saveAllPrevRrhhMetrics],
  ['PeopleAnalyzerSnapshot', saveAllPrevPeopleAnalyzer], // solo crea si no se capturó ya durante el mes
  // Va DESPUÉS de 'SeoSnapshot+DR' (que acaba de refrescar Project.domainRating, que el
  // snapshot copia) y ANTES de 'SeoAlerts', que lee el snapshot para avisar enlaces
  // perdidos. El `force: true` es necesario: sin él el cooldown de 6 h del verificador
  // puede saltear la corrida del 1° y el cierre contaría como activos enlaces que se
  // cayeron hace una semana — y ese número va al informe del cliente.
  ['Backlinks',          async () => { await verifyAllProjects({ force: true }); await saveAllBacklinkSnapshots() }],
  ['SeoAlerts',          checkAndSendAllSeoAlerts], // compara el mes cerrado vs anterior y avisa retrocesos
  ['StorageSnapshot',    freezeLastMonthStorageSnapshot], // congela el total de R2 del mes cerrado + avisa si supera el umbral
]
// Cada paso, y cada proyecto/workspace dentro de un paso, queda registrado en `JobRun`
// (lib/jobRuns.js, auditoría 8.2): si un deploy corta la cadena, la próxima corrida
// saltea lo ya hecho y retoma lo que falta o falló (hasta 3 intentos).
const { runChain, chainHasPending } = require('./lib/jobRuns')
const MONTHLY_CHAIN_LEASE_MS = 6 * 60 * 60 * 1000
cron.schedule('0 1 1 * *', () => runCron('monthlyChain', MONTHLY_CHAIN_LEASE_MS, async () => {
  console.log('[MonthlyChain] Iniciando cadena mensual de snapshots (1° del mes)...')
  const summary = await runChain(MONTHLY_CHAIN)
  console.log('[MonthlyChain] Cadena mensual completada:', JSON.stringify(summary))
}), { timezone: DEFAULT_TZ })

// Recuperación de la cadena mensual (auditoría 8.3): a los :30 de cada hora, del 1°
// desde las 02:30 hasta el 3, retoma lo que quedó sin hacer o falló. Misma lease que
// la cadena, así nunca corren dos a la vez; si no queda nada pendiente, no hace nada.
async function recoverMonthlyChain() {
  if (!await chainHasPending(MONTHLY_CHAIN)) return
  console.log('[MonthlyChain] Recuperación: retomando lo pendiente...')
  const summary = await runChain(MONTHLY_CHAIN)
  console.log('[MonthlyChain] Recuperación terminada:', JSON.stringify(summary))
}
cron.schedule('30 2-23 1 * *', () => runCron('monthlyChain', MONTHLY_CHAIN_LEASE_MS, recoverMonthlyChain), { timezone: DEFAULT_TZ })
cron.schedule('30 * 2-3 * *', () => runCron('monthlyChain', MONTHLY_CHAIN_LEASE_MS, recoverMonthlyChain), { timezone: DEFAULT_TZ })

// Trabajos colgados: además del barrido al arrancar, cada 15 min. En un deploy la
// instancia nueva arranca mientras la vieja trabaja; lo que la vieja deja cortado
// recién supera el umbral un rato después. Detalle en lib/staleJobs.js.
cron.schedule('7,22,37,52 * * * *', () => runCron('staleJobs', 10 * 60 * 1000, () => sweepStaleJobs()), { timezone: DEFAULT_TZ })

// Zips de facturas vencidos (24 h): borra el objeto de R2 y la fila. Cada hora.
cron.schedule('41 * * * *', () => runCron('financeExportPurge', 10 * 60 * 1000, async () => {
  const { purgeExpiredExports } = require('./services/financeExport.service')
  try { await purgeExpiredExports() }
  catch (err) { console.error('[Finanzas] Error borrando zips vencidos:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: aviso semanal de Productividad a admins/owners — lunes 08:00 ART
cron.schedule('0 8 * * 1', () => runCron('productivityDigest', 30 * 60 * 1000, async () => {
  console.log('[ProductivityDigest] Iniciando aviso semanal...')
  try { await sendAllProductivityDigests() }
  catch (err) { console.error('[ProductivityDigest] Error en cron semanal:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: aviso semanal de Prioridades (Marketing) a admins/owners — lunes 08:15 ART
cron.schedule('15 8 * * 1', () => runCron('marketingDigest', 30 * 60 * 1000, async () => {
  console.log('[MarketingDigest] Iniciando aviso semanal...')
  try { await sendAllMarketingDigests() }
  catch (err) { console.error('[MarketingDigest] Error en cron semanal:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: propuestas sin respuesta — avisa 3 días antes y cierra las vencidas. Diario 07:50
// ART, antes de los recordatorios de Ventas para que no incluyan lo que se cerró.
cron.schedule('50 7 * * *', () => runCron('proposalClose', 30 * 60 * 1000, async () => {
  const { runAllProposalClose } = require('./services/proposalClose.service')
  try { await runAllProposalClose() }
  catch (err) { console.error('[ProposalClose] Error en cron diario:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: recordatorios de Ventas (próximas acciones para hoy / vencidas) — diario 08:00 ART
cron.schedule('0 8 * * *', () => runCron('salesReminders', 30 * 60 * 1000, async () => {
  const { sendAllSalesReminders } = require('./services/salesReminders.service')
  try { await sendAllSalesReminders() }
  catch (err) { console.error('[SalesReminders] Error en cron diario:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: resumen diario de vencimientos de tareas (Task.dueDate) — diario 08:10 ART.
// Una notificación por persona ("Hoy vencen 2 tareas y tenés 1 vencida") + un aviso a
// quien delegó una tarea que venció ayer. Idempotente por día.
cron.schedule('10 8 * * *', () => runCron('taskDueDigest', 30 * 60 * 1000, async () => {
  const { sendAllDueDigests } = require('./services/taskDueDigest.service')
  try { await sendAllDueDigests() }
  catch (err) { console.error('[TaskDueDigest] Error en cron diario:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: motor de reglas de WhatsApp (reactivación automática con plantillas) — diario 08:05 ART
cron.schedule('5 8 * * *', () => runCron('whatsappAutomation', 30 * 60 * 1000, async () => {
  const { runAllWhatsappAutomations } = require('./services/whatsappAutomation.service')
  try { await runAllWhatsappAutomations() }
  catch (err) { console.error('[WhatsappAutomation] Error en cron diario:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: refresco de los calendarios traídos de afuera (Google ya conectado + URLs
// iCal) — cada 15 min. Es lo que mantiene fresco el cache que la vista Equipo y el
// buscador de huecos leen de OTRAS personas: al abrir el Calendario solo se
// refrescan los calendarios propios (ver externalCalendar.service#syncIfStale), que
// si no serían tantos fetchs de red como columnas tenga la vista. Cada calendario
// trae su propia ventana de frescura (10 min el de Google, 60 el de un ICS, que del
// lado de Google se regenera con horas de atraso), así que esto no le pega a nada
// que ya esté al día.
cron.schedule('*/15 * * * *', () => runCron('externalCalendarSync', 10 * 60 * 1000, async () => {
  const { syncAllDue } = require('./services/externalCalendar.service')
  try {
    const { checked, synced } = await syncAllDue()
    if (synced > 0) console.log(`[ExternalCalendar] ${synced}/${checked} calendarios refrescados.`)
  } catch (err) { console.error('[ExternalCalendar] Error en cron de refresco:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: retención de datos de Google — diario 04:15 ART. YouTube: programa el
// borrado de los datos de conexiones caídas (verificando antes contra Google) y de
// métricas sin canal, manda los avisos a los admins y ejecuta los borrados vencidos
// (7 días al desconectar, 28 si se cayó). Calendar: suelta las conexiones caídas hace
// más de 30 días. Ver youtubeRetention.service y googleCalendarRetention.service.
cron.schedule('15 4 * * *', () => runCron('googleDataRetention', 30 * 60 * 1000, async () => {
  try { await require('./services/youtubeRetention.service').runYouTubeRetention() }
  catch (err) { console.error('[YouTubeRetention] Error en cron diario:', err.message) }
  try { await require('./services/googleCalendarRetention.service').purgeStaleCalendarConnections() }
  catch (err) { console.error('[CalendarRetention] Error en cron diario:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: limpieza anual de Contenido — diario 08:00 ART. En enero avisa a los admins de
// cada workspace que el 1° de febrero se borran los archivos subidos desde Contenido de
// las piezas de años anteriores; recuerda 7 días antes y borra lo que quedó al vencer
// el plazo (en cualquier mes, por si el server estuvo caído ese día). Diario y no el
// día 1° para alcanzar a los workspaces que aparecen durante enero y para que el
// recordatorio salga a tiempo. Ver services/contentRetention.service.js.
cron.schedule('0 8 * * *', () => runCron('contentRetention', 2 * 60 * 60 * 1000, async () => {
  try {
    const s = await require('./services/contentRetention.service').runContentRetention()
    if (s.noticed || s.reminded || s.purged) console.log('[ContentRetention]', s)
  } catch (err) { console.error('[ContentRetention] Error en cron diario:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: refresco de YouTube a mitad de mes — día 15, 03:30 ART. Con la corrida del
// día 1 (MONTHLY_CHAIN) ningún título, miniatura ni chequeo de autorización pasa 30 días.
cron.schedule('30 3 15 * *', () => runCron('youtubeRefreshMid', 60 * 60 * 1000, async () => {
  try { await require('./services/youtubeRetention.service').refreshYouTubeData() }
  catch (err) { console.error('[YouTubeRetention] Error en refresco de mitad de mes:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: respuestas del bot de WhatsApp en espera (prioridad a los agentes de IA,
// WhatsappBotConfig.agentWaitMins) — cada minuto. Sin nada pendiente es un solo
// query indexado (botReplyDueAt).
cron.schedule('* * * * *', () => runCron('whatsappBotDue', 5 * 60 * 1000, async () => {
  const { runDueBotReplies } = require('./services/whatsappBot.service')
  try { await runDueBotReplies() }
  catch (err) { console.error('[WhatsApp Bot] Error en cron de respuestas en espera:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: salud del webhook de WhatsApp — cada 15 min. Detecta que Chakra dejó de
// mandar eventos (envíos sin confirmación, silencio raro para la cuenta), marca la
// cuenta y avisa a los admins una vez por episodio. Volver a 'ok' lo hace el
// propio webhook al recibir algo. Ver services/whatsappWebhookHealth.service.js.
cron.schedule('*/15 * * * *', () => runCron('whatsappWebhookHealth', 10 * 60 * 1000, async () => {
  const { checkAllWebhookHealth } = require('./services/whatsappWebhookHealth.service')
  try { await checkAllWebhookHealth() }
  catch (err) { console.error('[WhatsApp Health] Error en cron:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: recordatorio de abrir la app de WhatsApp Business en los números con
// Coexistence — 09:00 y 17:00 ART. Meta corta la conexión si el celular pasa ~14
// días sin abrir la app; se avisa a los 10 y a los 12 días (campana y mail). La
// segunda corrida solo cubre que la primera no haya corrido (un deploy): cada
// aviso sale una sola vez. Ver services/whatsappAppActivity.service.js.
cron.schedule('0 9,17 * * *', () => runCron('whatsappAppActivity', 10 * 60 * 1000, async () => {
  const { checkAllAppActivity } = require('./services/whatsappAppActivity.service')
  try { await checkAllAppActivity() }
  catch (err) { console.error('[WhatsApp App] Error en cron:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: envío de campañas de Mailing (Marketing → Mailing) — cada minuto. Lanza
// las programadas que vencieron y manda el próximo lote de cada proyecto
// respetando su ventana horaria y su tope diario. Sin campañas en curso son dos
// queries indexadas.
cron.schedule('* * * * *', () => runCron('mailingDispatch', 10 * 60 * 1000, async () => {
  const { dispatchTick } = require('./services/mailing/dispatcher')
  try { await dispatchTick() }
  catch (err) { console.error('[Mailing] Error en cron de envío:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: email al cliente cuando el equipo le responde en el hilo de una pieza de
// Contenido — cada minuto. Junta en un solo mail lo que el equipo escribió seguido
// (3 min sin mensajes nuevos, o 15 desde el primero). Sin respuestas pendientes es
// un solo query indexado. Ver services/contentClientReply.service.js.
cron.schedule('* * * * *', () => runCron('contentClientReplies', 5 * 60 * 1000, async () => {
  const { dispatchClientReplies } = require('./services/contentClientReply.service')
  try { await dispatchClientReplies() }
  catch (err) { console.error('[Contenido] Error en cron de respuestas al cliente:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: acumulación automática de vacaciones (regla "+N días cada M meses" por
// aniversario de ingreso) — diario 02:00 ART
cron.schedule('0 2 * * *', () => runCron('vacationAccrual', 30 * 60 * 1000, async () => {
  const { runVacationAccrualCheck } = require('./services/vacationAccrual.service')
  try { await runVacationAccrualCheck() }
  catch (err) { console.error('[VacationAccrual] Error en cron diario:', err.message) }
}), { timezone: DEFAULT_TZ })

// Cron: eliminar workspaces vencidos — cada 15 minutos. Ejecuta las solicitudes del
// owner (48 h) y las de inactividad; estas últimas se re-verifican antes de borrar.
cron.schedule('*/15 * * * *', () => runCron('workspaceDeletion', 10 * 60 * 1000, async () => {
  const { executeDueDeletions } = require('./services/inactiveWorkspaces.service')
  const r = await executeDueDeletions()
  if (r.due) console.log(`[WorkspaceDeletion] ${r.deleted}/${r.due} workspace(s) eliminado(s).`)
}))

// Cron: barrido de workspaces inactivos — diario a 10:00 ART. Marca, avisa (marca,
// 7 días y 1 día antes) y levanta marcas; no borra (eso lo hace el cron de arriba).
// Apagado por defecto: setting inactivityDeletionEnabled.
cron.schedule('0 10 * * *', () => runCron('inactivitySweep', 30 * 60 * 1000, async () => {
  try {
    const { runInactivitySweep } = require('./services/inactiveWorkspaces.service')
    const r = await runInactivitySweep()
    console.log('[Inactivity]', JSON.stringify(r))
  } catch (err) {
    console.error('[Inactivity] Error:', err.message)
  }
}), { timezone: DEFAULT_TZ })
