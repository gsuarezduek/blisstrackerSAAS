const prisma     = require('../lib/prisma')
const { runGeoAnalysis } = require('../services/geoAudit.service')
const { taskInclude } = require('./tasks/_shared')
const { MARKETING_PROJECT_WHERE } = require('../lib/projectModules')
const { visibleProjectWhere } = require('../lib/projectAccess')

const { anthropic, assertTokenBudget } = require('../lib/claude')
const { logTokens } = require('../lib/logTokens')
const { buildBusinessFacts, formatBusinessFactsBlock } = require('../lib/businessFacts')

/**
 * POST /api/marketing/geo/audit
 * Body: { projectId }
 * Crea un GeoAudit en estado "running" y dispara el análisis de forma async.
 */
async function runAudit(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const userId      = req.user.userId
    const { projectId } = req.body

    if (!projectId) return res.status(400).json({ error: 'projectId es requerido' })

    // Verificar que el proyecto pertenece al workspace y tiene URL
    const project = await prisma.project.findFirst({
      where: { id: Number(projectId), workspaceId, ...visibleProjectWhere(req) },
      select: { id: true, name: true, websiteUrl: true },
    })
    if (!project) return res.status(404).json({ error: 'Proyecto no encontrado' })
    if (!project.websiteUrl) return res.status(400).json({ error: 'El proyecto no tiene una URL configurada' })

    // Validar URL — agregar https:// si no tiene protocolo
    let url
    try {
      const raw = /^https?:\/\//i.test(project.websiteUrl)
        ? project.websiteUrl
        : 'https://' + project.websiteUrl
      url = new URL(raw).href
    } catch { return res.status(400).json({ error: 'La URL del proyecto no es válida' }) }

    // Crear el registro de audit
    const audit = await prisma.geoAudit.create({
      data: { workspaceId, projectId: project.id, url, status: 'pending' },
    })

    // Correr el análisis de forma async (no bloquea el response)
    setImmediate(() => runGeoAnalysis(audit.id, workspaceId, project.id, url, userId))

    res.status(201).json({ auditId: audit.id, ...audit })
  } catch (err) { next(err) }
}

/**
 * GET /api/marketing/geo/audits
 * Query: ?projectId=N&limit=10&summary=true
 * Sin projectId → devuelve el audit más reciente de cada proyecto (benchmark).
 */
async function listAudits(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const projectId   = req.query.projectId ? Number(req.query.projectId) : undefined
    const limit       = Math.min(Number(req.query.limit) || 10, 50)
    const summary     = req.query.summary === 'true'

    if (!projectId && summary) {
      // Benchmark: último audit completado de cada proyecto ACTIVO del workspace
      // con Marketing prendido (un proyecto apagado no está en esta sección).
      const projects = await prisma.project.findMany({
        where: { workspaceId, active: true, ...MARKETING_PROJECT_WHERE, ...visibleProjectWhere(req) },
        select: { id: true, name: true },
      })
      const results = await Promise.all(
        projects.map(async p => {
          const audit = await prisma.geoAudit.findFirst({
            where:   { projectId: p.id, workspaceId, status: 'completed' },
            orderBy: { createdAt: 'desc' },
            select:  { id: true, score: true, createdAt: true },
          })
          if (!audit) return null
          const band = audit.score >= 86 ? 'Excelente'
            : audit.score >= 68 ? 'Bueno'
            : audit.score >= 36 ? 'Base'
            : 'Crítico'
          return { projectId: p.id, projectName: p.name, score: audit.score, band, createdAt: audit.createdAt }
        })
      )
      return res.json(results.filter(Boolean))
    }

    const where = { workspaceId, ...(projectId ? { projectId } : {}), project: visibleProjectWhere(req) }

    const audits = await prisma.geoAudit.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take:    limit,
      select: {
        id: true, projectId: true, url: true, status: true,
        score: true, errorMsg: true, createdAt: true, updatedAt: true,
        project: { select: { name: true } },
      },
    })

    res.json(audits)
  } catch (err) { next(err) }
}

/**
 * GET /api/marketing/geo/audits/:id
 */
async function getAudit(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const id          = Number(req.params.id)

    const audit = await prisma.geoAudit.findFirst({
      where: { id, workspaceId, project: visibleProjectWhere(req) },
      include: {
        project: { select: { name: true, websiteUrl: true } },
        geoFindingTasks: {
          where: { kind: 'finding' },
          include: { task: { include: taskInclude } },
        },
      },
    })
    if (!audit) return res.status(404).json({ error: 'Audit no encontrado' })

    const taskByIndex = new Map(audit.geoFindingTasks.map(ft => [ft.itemIndex, ft.task]))
    const findings = JSON.parse(audit.findings).map((item, idx) => ({
      ...item,
      itemIndex: idx,
      taskId: taskByIndex.get(idx)?.id ?? null,
      task:   taskByIndex.get(idx) ?? null,
    }))

    const { geoFindingTasks, ...auditFields } = audit

    // Transparencia (#4): cuántas páginas analizó esta corrida, para que no quede
    // "a ciegas" si rastreó solo el home o también Contacto/Sobre Nosotros/etc.
    // llmsTxtExists: señal real para el botón "Generar llms.txt" del frontend, en vez
    // de buscar la palabra "llms" en el texto de los findings (ver geoAudit.service.js).
    let pagesCrawled = null
    let llmsTxtExists = null
    try {
      const raw = JSON.parse(audit.rawData || '{}')
      pagesCrawled  = raw.pagesCrawled ?? null
      llmsTxtExists = raw.llmsTxtExists ?? null
    } catch { /* ignore */ }

    res.json({
      ...auditFields,
      findings,
      recommendations: JSON.parse(audit.recommendations),
      pagesCrawled,
      llmsTxtExists,
    })
  } catch (err) { next(err) }
}

/**
 * POST /api/marketing/geo/audits/:auditId/findings/:itemIndex/task
 * Body: { taskId }
 * Vincula una tarea YA CREADA (vía el POST /tasks normal, con todas sus
 * validaciones de workspace/proyecto privado) a un ítem puntual del análisis
 * GEO. No crea la tarea acá — evita reimplementar esas validaciones a mano.
 */
async function linkFindingTask(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const auditId      = Number(req.params.auditId)
    const itemIndex    = Number(req.params.itemIndex)
    const { taskId }   = req.body

    if (!taskId) return res.status(400).json({ error: 'taskId es requerido' })

    const audit = await prisma.geoAudit.findFirst({
      where:  { id: auditId, workspaceId, project: visibleProjectWhere(req) },
      select: { id: true, projectId: true, findings: true },
    })
    if (!audit) return res.status(404).json({ error: 'Audit no encontrado' })

    const items = JSON.parse(audit.findings || '[]')
    if (!Number.isInteger(itemIndex) || itemIndex < 0 || itemIndex >= items.length) {
      return res.status(400).json({ error: 'itemIndex fuera de rango' })
    }

    // La tarea tiene que ser del mismo proyecto que el audit y del workspace actual —
    // evita que se vincule una tarea ajena pasando un id cualquiera.
    const taskRow = await prisma.task.findFirst({
      where:   { id: Number(taskId), projectId: audit.projectId },
      include: { workDay: { select: { workspaceId: true } } },
    })
    if (!taskRow || taskRow.workDay.workspaceId !== workspaceId) {
      return res.status(404).json({ error: 'Tarea no encontrada en este proyecto' })
    }

    try {
      const link = await prisma.geoFindingTask.create({
        data: { workspaceId, auditId, itemIndex, taskId: taskRow.id },
      })
      res.status(201).json(link)
    } catch (err) {
      if (err.code === 'P2002') {
        const existing = await prisma.geoFindingTask.findFirst({ where: { auditId, kind: 'finding', itemIndex } })
        return res.status(409).json({ error: 'already_linked', taskId: existing?.taskId })
      }
      throw err
    }
  } catch (err) { next(err) }
}

/**
 * GET /api/marketing/geo/audits/:id/llms-txt
 */
async function generateLlmsTxt(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const id          = Number(req.params.id)

    const audit = await prisma.geoAudit.findFirst({
      where:  { id, workspaceId, status: 'completed', project: visibleProjectWhere(req) },
      select: { rawData: true, url: true },
    })
    if (!audit) return res.status(404).json({ error: 'Audit no encontrado o no completado' })

    let raw = {}
    try { raw = JSON.parse(audit.rawData || '{}') } catch { /* ignore */ }

    const title       = raw.meta?.title       || ''
    const description = raw.meta?.description || ''
    const h2s         = (raw.meta?.h2 || []).slice(0, 5).join('\n- ')
    const url         = audit.url

    await assertTokenBudget(workspaceId) // 429 si el workspace agotó su presupuesto mensual de IA
    const message = await anthropic.messages.create({
      model:      'claude-haiku-4-5-20251001',
      max_tokens: 600,
      messages: [{
        role: 'user',
        content: `Generá un archivo llms.txt estándar para el sitio web con esta información:
URL: ${url}
Título: ${title}
Descripción: ${description}
Secciones principales: ${h2s || 'No disponibles'}

El formato estándar de llms.txt es:
# [Título del sitio]
> [Descripción breve en una oración]

## About
[Párrafo sobre el sitio]

## Topics
- [tema 1]
- [tema 2]
...

## Links
- [URL relevante]: [descripción]

Respondé SOLO con el contenido del archivo llms.txt, sin explicaciones adicionales.`,
      }],
    })
    logTokens('geoLlmsTxt', req.user.userId, message.usage, workspaceId).catch(() => {})

    const content = message.content[0].text.trim()
    res.json({ content })
  } catch (err) { next(err) }
}

/**
 * POST /api/marketing/geo/audits/:id/schema
 */
async function generateSchemaOrg(req, res, next) {
  try {
    const workspaceId = req.workspace.id
    const id          = Number(req.params.id)

    const audit = await prisma.geoAudit.findFirst({
      where:  { id, workspaceId, status: 'completed', project: visibleProjectWhere(req) },
      select: { id: true, rawData: true, url: true, projectId: true },
    })
    if (!audit) return res.status(404).json({ error: 'Audit no encontrado o no completado' })

    let raw = {}
    try { raw = JSON.parse(audit.rawData || '{}') } catch { /* ignore */ }

    // Return cached schemas if already generated
    if (raw.generatedSchemas) {
      return res.json({ schemas: raw.generatedSchemas })
    }

    // `schemasMissingAnyPage` mira todas las páginas rastreadas y resuelve subtipos
    // (lib/schemaOrgTypes.js); `schemasMissing` es solo del home y queda como fallback
    // para los audits guardados antes de este cambio. Generar un schema que el sitio ya
    // tiene en otra página era una de las quejas reportadas.
    const schemasMissing = raw.schemasMissingAnyPage || raw.schemasMissing || []
    const schemasPresent = raw.schemasPresentAnyPage || raw.schemasPresent || []
    const title          = raw.meta?.title       || ''
    const description    = raw.meta?.description || ''
    const url            = audit.url

    if (!schemasMissing.length) {
      return res.json({ schemas: [] })
    }

    // Datos reales del negocio: sin esto la IA no tenía de dónde sacar un teléfono o una
    // dirección, y el prompt le pedía inventarlos (ver lib/businessFacts.js).
    const [project, briefs] = await Promise.all([
      prisma.project.findFirst({ where: { id: audit.projectId, workspaceId }, select: { name: true, websiteUrl: true } }),
      prisma.projectBrief.findMany({
        where:  { projectId: audit.projectId, workspaceId, type: { in: ['marca', 'seo_sem'] } },
        select: { type: true, answers: true },
      }),
    ])
    const facts = buildBusinessFacts({
      project:  project || {},
      briefs,
      napRows:  Array.isArray(raw.napRows) ? raw.napRows : [],
    })

    await assertTokenBudget(workspaceId) // 429 si el workspace agotó su presupuesto mensual de IA
    const message = await anthropic.messages.create({
      model:      'claude-haiku-4-5-20251001',
      max_tokens: 3000,
      messages: [{
        role: 'user',
        content: `Generá JSON-LD Schema.org para los tipos faltantes en este sitio web.

URL: ${url}
Título: ${title}
Descripción: ${description}
Schemas ya presentes en el sitio (NO los generes de nuevo, incluidos sus subtipos): ${schemasPresent.join(', ') || 'ninguno'}
Schemas faltantes a generar: ${schemasMissing.join(', ')}

${formatBusinessFactsBlock(facts)}

NUNCA generes aggregateRating, reviewCount ni Review. Google exige que esos datos sean
reales y verificables en la página: inventarlos (o dejar un ejemplo que alguien publique
tal cual) expone al sitio a una acción manual por datos estructurados engañosos. Si el
negocio tiene reseñas reales, el markup lo tiene que armar alguien con los números a la
vista, no este generador. Lo mismo con openingHours y price: placeholder o nada.

Respondé SOLO con un JSON array válido y completo. Cada elemento tiene esta estructura:
[
  {
    "type": "Organization",
    "jsonLd": "<script type=\\"application/ld+json\\">{ ...JSON-LD minificado en una sola línea... }</script>",
    "placeholders": ["HORARIO"]
  }
]

"placeholders" lista los campos que dejás en {{MAYÚSCULAS}} para que los complete una
persona (array vacío si no dejaste ninguno).

IMPORTANTE: El JSON-LD dentro de "jsonLd" debe estar en UNA SOLA LÍNEA (sin saltos de línea) para evitar errores de parseo.`,
      }],
    })
    logTokens('geoSchema', req.user.userId, message.usage, workspaceId).catch(() => {})

    let schemas = []
    try {
      const raw2 = message.content[0].text.trim()
      const match = raw2.match(/\[[\s\S]*\]/)
      if (match) schemas = JSON.parse(match[0])
    } catch (err) {
      console.error('[GEO] Error parseando schemas:', err.message)
    }

    // Cache generated schemas in rawData to avoid re-calling Claude
    if (schemas.length > 0) {
      try {
        const updatedRaw = JSON.stringify({ ...raw, generatedSchemas: schemas })
        await prisma.geoAudit.update({
          where: { id: audit.id },
          data:  { rawData: updatedRaw },
        })
      } catch (err) {
        console.error('[GEO] Error cacheando schemas:', err.message)
      }
    }

    res.json({ schemas })
  } catch (err) { next(err) }
}

// ─── DELETE /geo/audits/:id ───────────────────────────────────────────────────

async function deleteAudit(req, res, next) {
  try {
    const id          = Number(req.params.id)
    const workspaceId = req.workspace.id

    const audit = await prisma.geoAudit.findFirst({ where: { id, workspaceId, project: visibleProjectWhere(req) } })
    if (!audit) return res.status(404).json({ error: 'Auditoría no encontrada' })

    await prisma.geoAudit.delete({ where: { id } })
    res.json({ ok: true })
  } catch (err) { next(err) }
}

module.exports = { runAudit, listAudits, getAudit, linkFindingTask, generateLlmsTxt, generateSchemaOrg, deleteAudit }
