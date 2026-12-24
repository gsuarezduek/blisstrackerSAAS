const prisma = require('../lib/prisma')
const { DEFAULT_TZ } = require('../utils/dates')
const { splitByResolution } = require('../lib/cannibalResolution')
const { splitByLive, competingUrls } = require('../lib/cannibalLive')
const { splitBrandConflicts } = require('../lib/cannibalBrand')
const { keywordPushItem } = require('../lib/keywordPushAdvice')

const PRIORITY_WEIGHT = { high: 3, medium: 2, low: 1 }

function normSeverity(sev) {
  const s = String(sev || '').toLowerCase()
  if (['critical', 'critico', 'crítico', 'alta', 'high', 'error'].includes(s)) return 'high'
  if (['warning', 'media', 'medium', 'warn'].includes(s))                       return 'medium'
  return 'low'
}

// Tope de enlaces perdidos que entran como hallazgo. Sin esto, un proyecto al que se
// le cayó medio perfil llenaría Prioridades con 80 filas y taparía todo lo demás.
const MAX_LOST_LINK_ITEMS = 5

// Inicio del mes en UTC — mismo criterio que el snapshot y las alertas al decidir si un
// `lostAt` cae en el mes.
function monthStartUtc(month) {
  const [y, m] = String(month).split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, 1))
}

function currentMonthStr() {
  const now = new Date(new Date().toLocaleString('en-US', { timeZone: DEFAULT_TZ }))
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

// Extrae términos significativos (>3 chars) de textos del brief, para matchear títulos
function extractTerms(texts) {
  const set = new Set()
  for (const t of texts) {
    if (!t || typeof t !== 'string') continue
    for (const raw of t.split(/[\n,;]+/)) {
      const term = raw.trim().toLowerCase()
      if (term.length > 3) set.add(term)
    }
  }
  return [...set]
}

/**
 * Agrega los diagnósticos ya guardados (GEO, canibalización, PageSpeed, keywords) en
 * un backlog priorizado. Determinístico, sin IA, sin persistir — extraído de
 * seoOpportunities.controller.js `getActionPlan` para reusarlo también desde el panel
 * cross-área "Hoy" (marketingPending.service.js). Devuelve `null` si el proyecto no
 * existe en el workspace.
 */
async function computeSeoActionItems({ projectId, workspaceId }) {
  const month = currentMonthStr()

  const project = await prisma.project.findFirst({ where: { id: projectId, workspaceId }, select: { id: true, name: true, cannibalBrandTerms: true } })
  if (!project) return null

  const [geoAudit, cannibal, psMobile, psDesktop, kwRankings, brief, cannibalResolutions, lostLinks] = await Promise.all([
    prisma.geoAudit.findFirst({
      where: { projectId, workspaceId, status: 'completed' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, score: true, findings: true, createdAt: true },
    }),
    prisma.cannibalReport.findFirst({
      where: { projectId, workspaceId, status: 'completed' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, conflicts: true, criticalCount: true, warningCount: true, createdAt: true },
    }),
    prisma.pageSpeedResult.findFirst({
      where: { projectId, workspaceId, strategy: 'mobile', status: 'done' },
      orderBy: { createdAt: 'desc' },
      select: { performanceScore: true, createdAt: true },
    }),
    prisma.pageSpeedResult.findFirst({
      where: { projectId, workspaceId, strategy: 'desktop', status: 'done' },
      orderBy: { createdAt: 'desc' },
      select: { performanceScore: true, createdAt: true },
    }),
    prisma.keywordRanking.findMany({
      where: { projectId, workspaceId, month, position: { gte: 3.5, lte: 20 } },
      select: { position: true, impressions: true, clicks: true, ctr: true, topPage: true, pageCount: true, trackedKeyword: { select: { query: true } } },
    }),
    prisma.projectBrief.findUnique({
      where: { projectId_type: { projectId, type: 'seo_sem' } },
      select: { answers: true },
    }),
    // Conflictos de canibalización que el equipo ya arregló: salen del backlog sin
    // esperar un análisis nuevo (ver lib/cannibalResolution.js).
    prisma.cannibalResolution.findMany({
      where:  { projectId, workspaceId },
      select: { query: true, language: true, status: true },
    }),
    // Enlaces entrantes que se cayeron en el mes. Es el hallazgo que nadie más ve:
    // Ahrefs descubre enlaces, no avisa cuando el que conseguiste en marzo murió en
    // agosto. Se ordenan por autoridad del sitio porque recuperar el de un medio
    // grande vale mucho más que el de un directorio.
    prisma.backlink.findMany({
      where:   { projectId, workspaceId, status: 'perdido', lostAt: { gte: monthStartUtc(month) } },
      orderBy: [{ domainRating: 'desc' }, { lostAt: 'desc' }],
      take:    MAX_LOST_LINK_ITEMS,
      select:  { sourceDomain: true, sourceUrl: true, linkType: true, domainRating: true, anchor: true },
    }),
  ])

  const items = []
  let n = 0
  const push = (it) => items.push({ key: `it-${n++}`, ...it })

  // GEO findings
  if (geoAudit?.findings) {
    let findings = []
    try { findings = JSON.parse(geoAudit.findings) } catch {}
    for (const f of findings) {
      push({
        source: 'geo', category: 'GEO',
        title:  f.action || f.title || 'Mejora GEO',
        detail: f.description || f.impact || '',
        priority: normSeverity(f.severity),
      })
    }
  }

  // Términos de marca vigentes: los usan canibalización y keywords.
  let brandTerms = []
  try { brandTerms = JSON.parse(project.cannibalBrandTerms || '[]') } catch {}

  // Canibalización (top conflictos abiertos por severidad)
  let openCannibal = []
  if (cannibal?.conflicts) {
    let conflicts = []
    try { conflicts = JSON.parse(cannibal.conflicts) } catch {}
    // Igual que en el detalle del reporte: fuera los resueltos a mano Y los que el sitio
    // ya resolvió (301/canonical/noindex verificados en vivo). Prioridades es la lista de
    // lo que falta hacer; una URL que ya redirige no es trabajo pendiente.
    // Y fuera las búsquedas de marca, con los términos VIGENTES (igual que getReport):
    // que el sitio salga dos veces cuando buscan su nombre no es canibalización, y sin
    // este paso "mdz rent a car" seguía en Prioridades aunque el detalle ya la mostrara
    // en su sección aparte.
    const { conflicts: nonBrand } = splitBrandConflicts(conflicts, { brandTerms })
    openCannibal = splitByLive(splitByResolution(nonBrand, cannibalResolutions).open).pending
    openCannibal
      .slice()
      .sort((a, b) => (b.severityScore || 0) - (a.severityScore || 0))
      .slice(0, 10)
      .forEach(c => push({
        source: 'cannibal', category: 'Canibalización',
        title:  `Resolver canibalización: "${c.query}"`,
        // Solo las que siguen compitiendo: una URL que ya redirige no cuenta (QA de
        // #34: "3 URLs compiten" incluía la redirigida).
        detail: (() => {
          const alive = competingUrls(c)
          const imp = alive.reduce((sum, u) => sum + (u.impressions || 0), 0)
          return `${alive.length} URLs compiten por la misma query · ${imp} impresiones en juego`
        })(),
        priority: normSeverity(c.severity),
      }))
  }

  // PageSpeed
  const psItem = (score, strategy) => {
    if (score == null || score >= 90) return
    push({
      source: 'pagespeed', category: 'Performance',
      title:  `Mejorar performance ${strategy} (${score}/100)`,
      detail: 'La velocidad de carga afecta el ranking y la conversión. Revisá oportunidades en la pestaña Web → Performance.',
      priority: score < 50 ? 'high' : score < 70 ? 'medium' : 'low',
    })
  }
  psItem(psMobile?.performanceScore, 'mobile')
  psItem(psDesktop?.performanceScore, 'desktop')

  // Keywords cerca del top 3: solo las que tienen una acción concreta (ver
  // lib/keywordPushAdvice.js). Antes era un ítem genérico por cada una.
  const cannibalQueries = new Set(openCannibal.map(c => String(c.query).toLowerCase()))
  kwRankings
    .sort((a, b) => (b.impressions || 0) - (a.impressions || 0))
    .map(r => keywordPushItem({ ...r, query: r.trackedKeyword.query }, { brandTerms, cannibalQueries }))
    .filter(Boolean)
    .slice(0, 10)
    .forEach(it => push({ source: 'keywords', category: 'Keywords', ...it }))

  // Enlaces entrantes perdidos — uno por enlace y no un "se perdieron N": el título
  // de un hallazgo es su identidad para "Ignorar" y para no duplicar la tarea (ver
  // marketingPending.service.js), y un contador cambia de valor en cada recálculo.
  lostLinks.forEach(l => push({
    source: 'backlinks', category: 'Enlaces',
    title:  `Recuperar el enlace perdido de ${l.sourceDomain}`,
    detail: [
      l.domainRating != null ? `Autoridad del sitio: ${Math.round(l.domainRating)}.` : null,
      l.anchor ? `Estaba con el texto "${l.anchor}".` : null,
      'La página sigue en línea pero ya no nos enlaza: escribile a quien la publicó antes de que se olvide el contacto.',
    ].filter(Boolean).join(' '),
    // Un dofollow perdido deja de transferir autoridad; un nofollow valía menos.
    priority: l.linkType === 'follow' ? 'high' : 'medium',
  }))

  // Foco del cliente (brief SEO/SEM) → prioriza items que lo mencionan
  const answers = brief?.answers && typeof brief.answers === 'object' ? brief.answers : {}
  const focus = {
    objetivo:             answers.objetivo || null,
    servicios_posicionar: answers.servicios_posicionar || null,
    keywords_objetivo:    answers.keywords_objetivo || null,
    urls_prioritarias:    answers.urls_prioritarias || null,
  }
  const focusTerms = extractTerms([answers.keywords_objetivo, answers.servicios_posicionar])
  for (const it of items) {
    it.focus = focusTerms.length > 0 && focusTerms.some(t => it.title.toLowerCase().includes(t))
  }

  // Orden: foco del cliente primero, luego prioridad
  items.sort((a, b) =>
    (b.focus - a.focus) ||
    (PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority]),
  )

  return {
    projectName: project.name,
    items,
    focus,
    sources: {
      geo:       geoAudit  ? { present: true, date: geoAudit.createdAt,  score: geoAudit.score } : { present: false },
      // Conteos sobre los conflictos ABIERTOS (los resueltos ya salieron), no los del
      // snapshot del run: si no, un proyecto con todo arreglado seguiría mostrando
      // "3 críticos" acá.
      cannibal:  cannibal  ? {
        present: true, date: cannibal.createdAt,
        critical: openCannibal.filter(c => c.severity === 'Alta').length,
        warning:  openCannibal.filter(c => c.severity === 'Media').length,
      } : { present: false },
      pagespeed: (psMobile || psDesktop) ? { present: true, mobile: psMobile?.performanceScore ?? null, desktop: psDesktop?.performanceScore ?? null } : { present: false },
      keywords:  { present: kwRankings.length > 0, count: kwRankings.length, month },
    },
    counts: { total: items.length, high: items.filter(i => i.priority === 'high').length },
  }
}

module.exports = { computeSeoActionItems, PRIORITY_WEIGHT }
