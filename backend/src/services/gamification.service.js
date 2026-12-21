// Motor de Gamification: visibilidad de juegos + cálculo de leaderboards.
//
// Las funciones de VISIBILIDAD son puras (sin DB) y están testeadas en
// tests/unit/gamification.service.test.js. Las de LEADERBOARD consultan Prisma.
//
// Cada juego es autónomo: su ranking se calcula al vuelo según su `scoring`.
//   - auto_metric : lee datos existentes (ej. delta de seguidores de IG por proyecto)
//   - vote        : cuenta GameVote por persona votada
//   - manual      : lee GameScore (puntos cargados por el admin)

const { Prisma } = require('@prisma/client')
const prisma = require('../lib/prisma')
const { marketingMetricDef } = require('../lib/gameCatalog')
const { DEFAULT_TZ } = require('../utils/dates')

// ─── Helpers de fecha en la timezone del workspace ────────────────────────────

/** Devuelve { y, m, d, weekday } de `date` en la timezone `tz`. m es 1-12, weekday 0=Dom..6=Sáb. */
function localParts(date, tz) {
  const d = date instanceof Date ? date : new Date(date)
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
  })
  const parts = fmt.formatToParts(d)
  const get = (t) => parts.find((p) => p.type === t)?.value
  const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
  return {
    y: Number(get('year')),
    m: Number(get('month')),
    d: Number(get('day')),
    weekday: WD[get('weekday')] ?? 0,
  }
}

/** Cantidad de días del mes `m` (1-12) del año `y`. */
function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate() }

/** "YYYY-MM-DD" de `date` en la timezone `tz`. */
function ymdString(date, tz) {
  const { y, m, d } = localParts(date, tz)
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

// ─── Motor de visibilidad (puro) ──────────────────────────────────────────────

/**
 * ¿El juego está visible para los usuarios en este momento?
 * Solo los juegos `active` pueden estar visibles; la regla decide la ventana.
 *   - always      : siempre (mientras esté activo)
 *   - date_range  : entre startDate y endDate (inclusive)
 *   - recurring   : ventana recurrente del mes/semana (ver isInRecurringWindow)
 */
function isGameVisible(game, now = new Date(), tz = DEFAULT_TZ) {
  if (!game || game.status !== 'active') return false
  const rule = game.visibilityRule || {}
  const mode = rule.mode || 'always'

  if (mode === 'always') return true

  if (mode === 'date_range') {
    if (game.startDate && now < new Date(game.startDate)) return false
    if (game.endDate && now > endOfDay(game.endDate)) return false
    return true
  }

  if (mode === 'recurring') return isInRecurringWindow(rule, now, tz)

  return true
}

/** endDate se interpreta inclusive: hasta el final de ese día (UTC del valor guardado). */
function endOfDay(date) {
  const d = new Date(date)
  // Si vino sin hora (medianoche UTC), extender al final del día para incluirlo.
  if (d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0) {
    return new Date(d.getTime() + 24 * 60 * 60 * 1000 - 1)
  }
  return d
}

/**
 * Ventanas recurrentes, evaluadas en la timezone del workspace:
 *   - last_n_days_of_month  : últimos `n` días del mes (ej. n=7 → última semana)
 *   - first_n_days_of_month : primeros `n` días del mes
 *   - day_range_of_month    : entre `fromDay` y `toDay` (inclusive)
 *   - weekdays              : ciertos días de la semana (`weekdays`: [0-6], 0=Dom)
 */
function isInRecurringWindow(rule, now = new Date(), tz = DEFAULT_TZ) {
  const { y, m, d, weekday } = localParts(now, tz)
  const dim = daysInMonth(y, m)

  switch (rule.kind) {
    case 'last_n_days_of_month': {
      const n = clampInt(rule.n, 1, 28, 7)
      return d >= dim - n + 1
    }
    case 'first_n_days_of_month': {
      const n = clampInt(rule.n, 1, 28, 7)
      return d <= n
    }
    case 'day_range_of_month': {
      const from = clampInt(rule.fromDay, 1, 31, 1)
      const to = clampInt(rule.toDay, 1, 31, dim)
      return d >= from && d <= Math.min(to, dim)
    }
    case 'weekdays': {
      const days = Array.isArray(rule.weekdays) ? rule.weekdays : []
      return days.includes(weekday)
    }
    default:
      return true
  }
}

function clampInt(v, min, max, def) {
  const n = Number(v)
  if (!Number.isFinite(n)) return def
  return Math.max(min, Math.min(max, Math.round(n)))
}

// ─── Leaderboards (consultan DB) ──────────────────────────────────────────────

/**
 * Calcula el ranking de un juego. Devuelve:
 *   { subjects: [{ subjectId, label, score, detail }], warnings: [str], totalVotes? }
 * Los subjects vienen ordenados de mejor a peor según la dirección del tipo.
 */
async function computeLeaderboard(game) {
  if (game.scoring === 'vote')        return leaderboardVote(game)
  if (game.scoring === 'manual')      return leaderboardManual(game)
  if (game.scoring === 'auto_metric') return leaderboardAutoMetric(game)
  if (game.scoring === 'quiz')        return leaderboardQuiz(game)
  return { subjects: [], warnings: [] }
}

// ─── Caché de rankings ────────────────────────────────────────────────────────
//
// El botón flotante de juegos (`GET /gamification/active`) lo pide cada persona
// conectada y calcula el ranking de cada juego visible; en los de métrica eso son
// consultas a los snapshots de Marketing. El ranking es el mismo para todo el
// workspace (lo que cambia por persona —ocultar votos, "mi voto"— se arma después),
// así que se guarda unos minutos por juego (auditoría 7.5).
//
// La entrada vale mientras el juego no cambie (`updatedAt`, `status`) y no pase el
// TTL. Lo que mueve un ranking sin tocar el juego —un voto, una entrega del
// cuestionario, puntajes manuales— llama a `invalidateLeaderboard`. Desactivar a una
// persona del equipo se ve al vencer el TTL. El panel de admin y el cierre del juego
// calculan siempre al día (`computeLeaderboard`).
const LEADERBOARD_TTL_MS = 3 * 60 * 1000
const LEADERBOARD_CACHE_MAX = 500
const leaderboardCache = new Map() // gameId → { stamp, at, promise }

function gameStamp(game) {
  const u = game.updatedAt instanceof Date ? game.updatedAt.getTime() : String(game.updatedAt ?? '')
  return `${u}|${game.status ?? ''}`
}

/** Igual que `computeLeaderboard`, pero reutiliza el cálculo de los últimos minutos. */
function cachedLeaderboard(game, now = Date.now()) {
  const stamp = gameStamp(game)
  const hit = leaderboardCache.get(game.id)
  if (hit && hit.stamp === stamp && now - hit.at < LEADERBOARD_TTL_MS) return hit.promise
  // Se guarda la promesa: dos pedidos simultáneos comparten un solo cálculo.
  const promise = computeLeaderboard(game)
  promise.catch(() => { if (leaderboardCache.get(game.id)?.promise === promise) leaderboardCache.delete(game.id) })
  if (leaderboardCache.size >= LEADERBOARD_CACHE_MAX) {
    for (const [id, e] of leaderboardCache) if (now - e.at >= LEADERBOARD_TTL_MS) leaderboardCache.delete(id)
    if (leaderboardCache.size >= LEADERBOARD_CACHE_MAX) leaderboardCache.clear()
  }
  leaderboardCache.set(game.id, { stamp, at: now, promise })
  return promise
}

function invalidateLeaderboard(gameId) {
  leaderboardCache.delete(gameId)
}

function _resetLeaderboardCache() {
  leaderboardCache.clear()
}

/**
 * Personas que pueden figurar en un ranking de sujetos-PERSONA, indexadas por userId.
 *
 * Quien fue desactivado del workspace deja de competir: su entrega, sus votos y sus
 * puntos salen del ranking y de los conteos de participación, igual que desaparece del
 * resto de los listados del equipo. Única excepción: el ganador que ya quedó anunciado
 * (`winnerSubject` se congela al finalizar el juego) — sacarlo del podio dejaría el
 * banner "🏆 Fulano" sin su fila, contradiciendo lo que el equipo ya vio.
 */
async function rankablePeople(game) {
  const members = await prisma.workspaceMember.findMany({
    where: { workspaceId: game.workspaceId },
    include: { user: { select: { id: true, name: true, avatar: true } } },
  })
  const winnerId = String(game.winnerSubject?.subjectId ?? '')
  const out = new Map()
  for (const m of members) {
    if (m.active || String(m.userId) === winnerId) out.set(m.userId, m)
  }
  return out
}

/** Cuestionario: ranking por puntaje de las entregas. */
async function leaderboardQuiz(game) {
  const subs = await prisma.gameQuizSubmission.findMany({ where: { gameId: game.id } })
  if (!subs.length) return { subjects: [], warnings: [] }

  const people = await rankablePeople(game)
  const subjects = subs
    .filter((s) => people.has(s.userId))
    .map((s) => {
      const u = people.get(s.userId)?.user
      return {
        subjectId: String(s.userId),
        label: u?.name || `Usuario ${s.userId}`,
        avatar: u?.avatar || null,
        score: s.score,
        detail: { submittedAt: s.submittedAt },
      }
    })
  // Mayor puntaje primero; a igualdad, quien entregó antes va arriba.
  subjects.sort((a, b) => b.score - a.score || new Date(a.detail.submittedAt) - new Date(b.detail.submittedAt))
  return { subjects, warnings: [] }
}

/** Votación: cuenta votos por persona candidata. */
async function leaderboardVote(game) {
  const cfg = game.config || {}
  const candidateIds = Array.isArray(cfg.candidateIds) ? cfg.candidateIds.map(Number) : null

  const people = await rankablePeople(game)
  const candidates = candidateIds?.length
    ? [...people.values()].filter((mm) => candidateIds.includes(mm.userId))
    : [...people.values()]

  const votes = await prisma.gameVote.findMany({ where: { gameId: game.id } })
  const tally = new Map()
  for (const v of votes) tally.set(v.targetUserId, (tally.get(v.targetUserId) || 0) + 1)

  const subjects = candidates.map((mm) => ({
    subjectId: String(mm.userId),
    label: mm.user?.name || `Usuario ${mm.userId}`,
    avatar: mm.user?.avatar || null,
    score: tally.get(mm.userId) || 0,
    detail: {},
  }))
  subjects.sort((a, b) => b.score - a.score)
  // El total son los votos que efectivamente se ven: un voto a alguien que ya no está en
  // el equipo (o que quedó fuera de los candidatos) no aparece en ninguna fila, así que
  // sumarlo al total dejaría un "N votos" que no cierra con el ranking.
  const totalVotes = subjects.reduce((acc, s) => acc + s.score, 0)
  return { subjects, warnings: [], totalVotes }
}

/** Manual: lee los puntos cargados por el admin. */
async function leaderboardManual(game) {
  const rows = await prisma.gameScore.findMany({ where: { gameId: game.id } })
  const labels = await resolveSubjectLabels(game, rows.map((r) => r.subjectId))
  const subjects = rows.map((r) => ({
    subjectId: r.subjectId,
    label: r.label || labels.get(r.subjectId) || r.subjectId,
    score: r.points,
    detail: r.detail || {},
  }))
  subjects.sort((a, b) => b.score - a.score)
  return { subjects, warnings: [] }
}

/**
 * Auto por métrica (tipo marketing_project_competition). La métrica concreta sale
 * de `game.config.metric` (catálogo MARKETING_METRICS). Compatibilidad: un juego
 * legacy del tipo viejo `instagram_followers_competition` se mapea a seguidores IG.
 */
async function leaderboardAutoMetric(game) {
  const metricKey = game.config?.metric
    || (game.type === 'instagram_followers_competition' ? 'followers_instagram' : null)
  const metric = marketingMetricDef(metricKey)
  if (!metric) return { subjects: [], warnings: ['La competencia no tiene una métrica configurada'] }

  const tz = await workspaceTz(game.workspaceId)
  const cfg = game.config || {}
  const projectIds = Array.isArray(cfg.projectIds) ? cfg.projectIds.map(Number) : null
  // Sin proyectos privados: el ranking lo ve todo el workspace (y el mail de fin de
  // juego también), y mostraría métricas de Marketing (seguidores, gasto en anuncios)
  // de un proyecto que solo ve su equipo.
  const projects = await prisma.project.findMany({
    where: { workspaceId: game.workspaceId, active: true, isPrivate: false, ...(projectIds?.length ? { id: { in: projectIds } } : {}) },
    select: { id: true, name: true, domainRating: true },
  })
  const months = monthsBetween(game.startDate, game.endDate, tz)

  // Una consulta por métrica para todos los proyectos juntos (auditoría 7.5); antes
  // eran una o dos por proyecto, una detrás de otra.
  let values
  try { values = await marketingMetricValues(metric, projects, game, months, tz) }
  catch { values = new Map(projects.map((p) => [p.id, { value: null, detail: { error: true } }])) }

  const warnings = []
  const subjects = []
  for (const p of projects) {
    const r = values.get(p.id) || { value: null, detail: {} }
    if (r.value == null) {
      subjects.push({ subjectId: String(p.id), label: p.name, score: 0, detail: { ...r.detail, noData: true } })
      warnings.push(`${p.name}: sin datos para esta métrica en el período`)
      continue
    }
    subjects.push({ subjectId: String(p.id), label: p.name, score: r.value, detail: r.detail })
  }

  subjects.sort((a, b) => b.score - a.score)
  return { subjects, warnings, metric: { key: metricKey, label: metric.label, unit: metric.unit, growth: !!metric.growth } }
}

// Tabla de logs diarios de seguidores por red: delegate del client Prisma y nombre
// de la tabla (para la consulta del baseline, que va en SQL).
const FOLLOWER_LOG = {
  instagram: { model: 'instagramFollowerLog', table: 'InstagramFollowerLog' },
  tiktok:    { model: 'tikTokFollowerLog',    table: 'TikTokFollowerLog' },
  linkedin:  { model: 'linkedinFollowerLog',  table: 'LinkedinFollowerLog' },
  facebook:  { model: 'facebookFollowerLog',  table: 'FacebookFollowerLog' },
}

function byProject(rows) {
  const out = new Map()
  for (const r of rows) {
    if (!out.has(r.projectId)) out.set(r.projectId, [])
    out.get(r.projectId).push(r)
  }
  return out
}

// Valor de la métrica de marketing de cada proyecto: Map projectId → { value, detail },
// con value=null cuando no hay datos.
async function marketingMetricValues(metric, projects, game, months, tz) {
  const ids = projects.map((p) => p.id)
  if (!ids.length) return new Map()
  switch (metric.kind) {
    case 'followers':     return followerDeltas(metric.network, ids, game, tz)
    case 'interaction':   return interactionSums(metric.network, ids, game.workspaceId, months)
    case 'web_visits':    return webVisits(ids, game.workspaceId, months)
    case 'geo_score':     return geoScores(ids, game.workspaceId)
    case 'domain_rating': return new Map(projects.map((p) => [p.id, { value: p.domainRating ?? null, detail: {} }]))
    case 'ads_ctr':       return adsMetric('ctr', ids, game.workspaceId, game.config?.adsPlatform, months)
    case 'ads_spend':     return adsMetric('spend', ids, game.workspaceId, game.config?.adsPlatform, months)
    default:              return new Map()
  }
}

// Delta de seguidores en el período (logs diarios, exacto por rango de fechas).
// El baseline es el ÚLTIMO log estrictamente anterior a `fromStr` (el cierre del período
// previo), igual que la lista general cross-proyecto (marketingSummary.newFollowersByProject):
// así "seguidores nuevos" cuenta también el salto entre el cierre del mes anterior y el primer
// log del período, y no se pierde crecimiento si falta el log del primer día. Fallback: si no
// hay ningún log antes del período, se usa el primer log dentro del rango.
async function followerDeltas(network, projectIds, game, tz) {
  const def = FOLLOWER_LOG[network]
  const model = def && prisma[def.model]
  const out = new Map()
  if (!model) return out
  const fromStr = game.startDate ? ymdString(game.startDate, tz) : null
  const toStr   = game.endDate ? ymdString(game.endDate, tz) : null
  const [logs, baselines] = await Promise.all([
    model.findMany({
      where: { projectId: { in: projectIds }, ...(fromStr || toStr ? { date: { ...(fromStr ? { gte: fromStr } : {}), ...(toStr ? { lte: toStr } : {}) } } : {}) },
      orderBy: { date: 'asc' },
      select: { projectId: true, date: true, followersCount: true },
    }),
    // Último log antes del período, uno por proyecto. En SQL porque el `distinct` de
    // Prisma deduplica en memoria: traería todo el historial de cada proyecto.
    fromStr
      ? prisma.$queryRaw`SELECT DISTINCT ON ("projectId") "projectId", "followersCount" FROM ${Prisma.raw(`"${def.table}"`)} WHERE "projectId" IN (${Prisma.join(projectIds)}) AND "date" < ${fromStr} ORDER BY "projectId", "date" DESC`
      : [],
  ])
  const logsBy = byProject(logs)
  const baseBy = new Map(baselines.map((b) => [Number(b.projectId), b.followersCount]))

  for (const id of projectIds) {
    const rows = logsBy.get(id) || []
    if (!rows.length) { out.set(id, { value: null, detail: { insufficientData: true, endFollowers: null } }); continue }
    const end = rows[rows.length - 1].followersCount
    let start = baseBy.has(id) ? baseBy.get(id) : null
    // Fallback: sin log previo, se ancla en el primer log dentro del rango.
    if (start == null) {
      if (rows.length < 2) { out.set(id, { value: null, detail: { insufficientData: true, endFollowers: end } }); continue }
      start = rows[0].followersCount
    }
    out.set(id, { value: end - start, detail: { startFollowers: start, endFollowers: end } })
  }
  return out
}

// Arma el Map por proyecto con `fn(rows)` para los que tienen filas y `empty` para el resto.
function perProject(projectIds, rows, fn, empty = { value: null, detail: {} }) {
  const by = byProject(rows)
  return new Map(projectIds.map((id) => [id, by.has(id) ? fn(by.get(id)) : empty]))
}

// Interacciones del período (snapshots mensuales). Fórmulas espejo del motor de objetivos.
async function interactionSums(network, projectIds, workspaceId, months) {
  const where = { projectId: { in: projectIds }, workspaceId, month: { in: months } }
  if (network === 'instagram') {
    const rows = await prisma.instagramSnapshot.findMany({ where, select: { projectId: true, avgLikes: true, avgComments: true, postsCount: true } })
    return perProject(projectIds, rows, (rs) => ({ value: Math.round(rs.reduce((s, r) => s + ((r.avgLikes ?? 0) + (r.avgComments ?? 0)) * (r.postsCount ?? 0), 0)), detail: { approx: true } }))
  }
  if (network === 'tiktok') {
    const rows = await prisma.tikTokSnapshot.findMany({ where, select: { projectId: true, avgLikes: true, avgComments: true, avgShares: true, postsThisMonth: true } })
    return perProject(projectIds, rows, (rs) => ({ value: Math.round(rs.reduce((s, r) => s + ((r.avgLikes ?? 0) + (r.avgComments ?? 0) + (r.avgShares ?? 0)) * (r.postsThisMonth ?? 0), 0)), detail: { approx: true } }))
  }
  const model = network === 'facebook' ? prisma.facebookSnapshot : prisma.linkedinSnapshot
  const rows = await model.findMany({ where, select: { projectId: true, totalLikes: true, totalComments: true, totalShares: true } })
  return perProject(projectIds, rows, (rs) => ({ value: rs.reduce((s, r) => s + (r.totalLikes ?? 0) + (r.totalComments ?? 0) + (r.totalShares ?? 0), 0), detail: {} }))
}

// Visitas web (suma de sesiones de AnalyticsSnapshot del período).
async function webVisits(projectIds, workspaceId, months) {
  const rows = await prisma.analyticsSnapshot.findMany({ where: { projectId: { in: projectIds }, workspaceId, month: { in: months } }, select: { projectId: true, sessions: true } })
  return perProject(projectIds, rows, (rs) => ({ value: rs.reduce((s, r) => s + (r.sessions ?? 0), 0), detail: { monthsWithData: rs.length } }))
}

// Score GEO más reciente (GeoAudit completado) de cada proyecto.
async function geoScores(projectIds, workspaceId) {
  const rows = await prisma.geoAudit.findMany({
    where: { projectId: { in: projectIds }, workspaceId, status: 'completed', score: { not: null } },
    orderBy: { updatedAt: 'desc' }, select: { projectId: true, score: true, updatedAt: true },
  })
  // Vienen del más nuevo al más viejo: el primero de cada proyecto es el vigente.
  return perProject(projectIds, rows, (rs) => ({ value: rs[0].score ?? null, detail: { date: rs[0].updatedAt ?? null } }), { value: null, detail: { date: null } })
}

// Ads: CTR (ponderado por impresiones) o inversión (suma de spend) del período.
const ADS_METRIC_TYPES = new Set(['meta_ads', 'google_ads', 'chatgpt_ads'])

async function adsMetric(which, projectIds, workspaceId, platform, months) {
  const type = ADS_METRIC_TYPES.has(platform) ? platform : 'meta_ads'
  const rows = await prisma.adsSnapshot.findMany({ where: { projectId: { in: projectIds }, workspaceId, type, month: { in: months } }, select: { projectId: true, spend: true, clicks: true, impressions: true, ctr: true } })
  return perProject(projectIds, rows, (rs) => {
    if (which === 'spend') {
      return { value: parseFloat(rs.reduce((s, r) => s + (r.spend ?? 0), 0).toFixed(2)), detail: { platform: type } }
    }
    const totImp = rs.reduce((s, r) => s + (r.impressions ?? 0), 0)
    const totClk = rs.reduce((s, r) => s + (r.clicks ?? 0), 0)
    let ctr
    if (totImp > 0) ctr = parseFloat((totClk / totImp * 100).toFixed(2))
    else {
      const ctrs = rs.map((r) => r.ctr).filter((v) => v != null)
      ctr = ctrs.length ? parseFloat((ctrs.reduce((s, v) => s + v, 0) / ctrs.length).toFixed(2)) : null
    }
    return { value: ctr, detail: { platform: type } }
  }, { value: null, detail: { platform: type, disconnected: true } })
}

// Enumera los meses "YYYY-MM" cubiertos por [startDate, endDate] (en la TZ del workspace).
// Sin fechas, usa el mes actual.
function monthsBetween(startDate, endDate, tz) {
  const end = endDate ? ymdString(endDate, tz).slice(0, 7) : ymdString(new Date(), tz).slice(0, 7)
  const start = startDate ? ymdString(startDate, tz).slice(0, 7) : end
  const [ey, em] = end.split('-').map(Number)
  let [y, m] = start.split('-').map(Number)
  const out = []
  let guard = 0
  while ((y < ey || (y === ey && m <= em)) && guard < 120) {
    out.push(`${y}-${String(m).padStart(2, '0')}`)
    m++; if (m > 12) { m = 1; y++ }
    guard++
  }
  return out.length ? out : [end]
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function workspaceTz(workspaceId) {
  const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { timezone: true } })
  return ws?.timezone || DEFAULT_TZ
}

/** Resuelve etiquetas (nombres) para una lista de subjectId según el subjectType del juego. */
async function resolveSubjectLabels(game, subjectIds) {
  const map = new Map()
  if (!subjectIds.length) return map
  const ids = subjectIds.map(Number).filter(Number.isFinite)

  if (game.subjectType === 'project') {
    const rows = await prisma.project.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })
    rows.forEach((r) => map.set(String(r.id), r.name))
  } else if (game.subjectType === 'person') {
    const rows = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })
    rows.forEach((r) => map.set(String(r.id), r.name))
  } else if (game.subjectType === 'team') {
    const rows = await prisma.gameTeam.findMany({ where: { gameId: game.id } })
    rows.forEach((r) => map.set(r.id, r.name))
  }
  return map
}

/**
 * Resuelve el ganador de un juego a partir de su leaderboard.
 * Devuelve { subjectId, label, score } o null si no hay puntaje > 0.
 */
async function resolveWinner(game) {
  // Cuestionario marcado como "sin puntos": es informativo, no compite por un ganador.
  if (game.scoring === 'quiz' && game.config?.withPoints === false) return null
  const { subjects } = await computeLeaderboard(game)
  const top = subjects[0]
  if (!top || top.score <= 0) return null
  return { subjectId: top.subjectId, label: top.label, score: top.score }
}

module.exports = {
  // visibilidad (puro)
  isGameVisible, isInRecurringWindow, localParts, daysInMonth, ymdString, monthsBetween,
  // leaderboards (DB)
  computeLeaderboard, resolveWinner, resolveSubjectLabels, rankablePeople,
  cachedLeaderboard, invalidateLeaderboard, LEADERBOARD_TTL_MS, _resetLeaderboardCache,
}
