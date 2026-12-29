const { z } = require('zod')
const { BLOCK_TYPES, normalizeBlock } = require('../lib/proposalDoc')
const { todayString, DEFAULT_TZ } = require('../utils/dates')
const { financeTools } = require('./financeTools')

// Catálogo declarativo de tools del MCP. Cada entrada mapea 1:1 a un endpoint
// que ya existe en la API (ver docs/claude/api-routes.md) — acá no hay lógica
// de negocio nueva, sólo qué llamar y cómo armar query/body a partir de los
// argumentos que manda el cliente MCP (Grok). `server.js` las registra todas
// contra el mismo ejecutor genérico (apiBridge.callApi).

// Semana ISO ("2026-W49") y trimestre ("2026-Q4") de hoy, para los defaults de las
// tools de EOS. Con la zona por defecto y no la del workspace (el catálogo no la
// conoce): la diferencia solo se nota unas horas en el borde de una semana.
function currentIsoWeek() {
  const [y, m, d] = todayString(DEFAULT_TZ).split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  dt.setUTCDate(dt.getUTCDate() + 4 - (dt.getUTCDay() || 7))
  const week = Math.ceil(((dt - Date.UTC(dt.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7)
  return `${dt.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}
function currentQuarter() {
  const today = todayString(DEFAULT_TZ)
  return `${today.slice(0, 4)}-Q${Math.floor((Number(today.slice(5, 7)) - 1) / 3) + 1}`
}

const projectIdParam = { projectId: z.number().int().describe('ID del proyecto (ver marketing_list_projects / list_projects)') }

// Una entrada por red social — misma forma de endpoint (GET /marketing/projects/:id/<red>),
// evita repetir 5 objetos casi idénticos a mano.
const NETWORKS = ['instagram', 'tiktok', 'youtube', 'linkedin', 'facebook']

const LEAD_STATUS_ENUM = z.enum(['prospecto', 'contactado', 'reunion', 'propuesta', 'ganado', 'perdido'])
// No es un enum cerrado: además del catálogo base (salesCatalog.js) cada
// workspace suma orígenes propios, y el backend valida contra los dos. La lista
// del workspace está en ventas_origins_list.
const LEAD_ORIGIN_ENUM = z.string().max(60).describe(
  `Key del origen: una del catálogo base (${require('../lib/salesCatalog').LEAD_ORIGIN_KEYS.join(', ')}) o un origen propio del workspace (empiezan con "c_", ver ventas_origins_list).`,
)

// Un plan de precio de una propuesta (ver docs/claude/ventas.md "Generador de
// propuestas") — para GENERAR una propuesta nueva.
const planSchema = z.object({
  label: z.string().optional().describe('Nombre del plan, ej. "Básico"'),
  price: z.number().optional().describe('Precio mensual (exacto, no lo infiere la IA)'),
  currency: z.string().optional().describe('Default: la moneda del lead'),
  plusIva: z.boolean().optional().describe('Si el precio es + IVA'),
  serviceIds: z.array(z.number().int()).optional().describe('IDs del catálogo de Servicios'),
  serviceNames: z.array(z.string()).optional().describe('Servicios libres (no del catálogo)'),
})

// Un plan para EDITAR una propuesta ya generada. Mismos campos, otra semántica:
// cada campo ausente conserva lo guardado en ese plan (se emparejan por posición).
// Existe porque el PATCH espera los planes completos — `services: [{name,
// description}]` incluido — y mandarle el `planSchema` de arriba dejaba cada
// plan sin servicios: "subí el Básico a 450.000" vaciaba la lista de servicios
// y la tabla de inversión de la propuesta.
const planUpdateSchema = z.object({
  label: z.string().optional().describe('Nombre del plan'),
  price: z.number().nullable().optional().describe('Precio mensual exacto (null = "A definir")'),
  currency: z.string().optional(),
  plusIva: z.boolean().optional().describe('Si el precio es + IVA'),
  serviceIds: z.array(z.number().int()).optional().describe('Reemplaza los servicios del plan: IDs del catálogo (services_list)'),
  serviceNames: z.array(z.string()).optional().describe('Reemplaza los servicios del plan: nombres (si coincide con uno ya cargado, conserva su descripción)'),
})

// Funde los planes que manda el agente sobre los guardados (por posición). Un
// plan sin `serviceIds` ni `serviceNames` conserva sus servicios; con alguno de
// los dos, la lista se reemplaza entera. Los planes que no se mandan se eliminan.
function mergeProposalPlans(current, incoming, catalogById = new Map()) {
  const saved = Array.isArray(current) ? current : []
  const knownDescription = new Map(saved.flatMap(p => (p.services || []).map(s => [s.name, s.description ?? null])))
  return incoming.map((p, i) => {
    const base = saved[i] || {}
    let services = Array.isArray(base.services) ? base.services : []
    if (p.serviceIds !== undefined || p.serviceNames !== undefined) {
      const fromCatalog = (p.serviceIds || []).map(id => catalogById.get(id)).filter(Boolean)
        .map(r => ({ name: r.name, description: r.description || null }))
      const free = (p.serviceNames || []).map(n => n.trim()).filter(Boolean)
        .map(name => ({ name, description: knownDescription.get(name) ?? null }))
      const seen = new Set()
      services = [...fromCatalog, ...free].filter(s => (seen.has(s.name) ? false : (seen.add(s.name), true)))
    }
    return {
      label: p.label ?? base.label,
      price: p.price !== undefined ? p.price : (base.price ?? null),
      currency: p.currency ?? base.currency,
      plusIva: p.plusIva ?? base.plusIva === true,
      services,
    }
  })
}

// Busca una propuesta de un lead (no hay GET de una sola: se lee la lista).
async function findProposal(call, leadId, proposalId) {
  const list = await call('GET', `/ventas/leads/${leadId}/proposals`)
  if (list.status >= 400) return { error: list }
  const proposal = Array.isArray(list.data) ? list.data.find(p => p.id === proposalId) : null
  if (!proposal) return { error: { status: 404, data: { error: 'Propuesta no encontrada en ese lead' } } }
  return { proposal }
}

// Estructura de cada bloque del documento de una propuesta — espejo legible de
// NORMALIZERS en lib/proposalDoc.js (si se suma un bloque o un campo, actualizar
// los dos). Todos los bloques llevan además `type` y `heading` (título, opcional).
const PROPOSAL_BLOCK_FIELDS = `- text: subheading, paragraphs[] (hasta 8 párrafos)
- callout: label, text — un destacado
- before_after: fromLabel, from, toLabel, to, note — de dónde a dónde
- cards: subheading, intro, variant ("plain"|"funnel"), columns (2-4), items[{tag, title, text}], outro
- bars: intro, items[{label, value 0-100}], outro
- pills: subheading, intro, items[] (textos cortos)
- steps: intro, variant ("timeline"|"numbered"), items[{title, text}], outro
- services: intro, items[{name, intro, bullets[]}] — el texto de cada servicio. La LISTA de servicios sale de los planes, no de acá: cada item se muestra solo si su \`name\` coincide con un servicio de un plan.
- pricing: intro, note — la tabla y los montos salen de los planes (ventas_lead_proposal_update), nunca de acá.
- closing: label, quote, text — cierre
En los textos solo se interpreta **negrita**.`

// Aplica la edición de un bloque: los campos que se mandan pisan los del bloque,
// los que no se mandan quedan. Devuelve el bloque normalizado (lo mismo que va a
// guardar el backend) + avisos de lo que la normalización tiró o recortó en
// silencio — sin esto el agente no tiene forma de enterarse.
function applyProposalBlockEdit(existing, patch, plans) {
  const block = normalizeBlock({ ...existing, ...patch })
  if (!block) {
    return { error: `Tipo de bloque inválido: "${patch.type}". Válidos: ${BLOCK_TYPES.join(', ')}` }
  }
  const warnings = []
  const ignored = Object.keys(patch).filter(k => !(k in block))
  if (ignored.length) warnings.push(`Campos ignorados (un bloque "${block.type}" no los tiene): ${ignored.join(', ')}`)
  for (const k of Object.keys(patch)) {
    const sent = patch[k]
    const kept = block[k]
    if (typeof sent === 'string' && typeof kept === 'string' && kept.length < sent.trim().length) {
      warnings.push(`"${k}" se recortó a ${kept.length} caracteres (tope del campo)`)
    } else if (Array.isArray(sent) && Array.isArray(kept) && kept.length < sent.length) {
      warnings.push(`"${k}" quedó con ${kept.length} de ${sent.length} elementos (tope del bloque o elementos vacíos)`)
    }
  }
  if (block.type === 'services') {
    const norm = s => String(s || '').trim().toLowerCase()
    const planNames = new Set((plans || []).flatMap(p => (p.services || []).map(s => norm(s.name))))
    const orphans = block.items.map(i => i.name).filter(n => !planNames.has(norm(n)))
    if (planNames.size && orphans.length) {
      warnings.push(`Estos servicios no están en ningún plan y NO se van a mostrar: ${orphans.join(', ')}. Para renombrar o sumar un servicio, cambialo en los planes (ventas_lead_proposal_update con serviceNames).`)
    }
  }
  return { block, warnings }
}

// Versión corta de una TAREA para las tools que devuelven tareas. `taskInclude`
// (controllers/tasks/_shared.js) trae `project: true` — la ficha ENTERA del proyecto,
// con sus JSON de redes, defaults de integraciones y URLs protegidas — más el array
// de sesiones, porque es lo que necesita el Dashboard. Una cola de 10 tareas de
// agente son decenas de KB de los que el agente usa el id, el título y el nombre del
// proyecto. Se recorta acá y no en `taskInclude` porque ese include lo comparte el
// frontend, que sí usa el resto.
//
// Se queda con TODOS los campos propios de la tarea (son escalares baratos y
// cualquiera puede importarle) y sustituye lo gordo: el proyecto pasa a {id,name} y
// las sesiones a `workedMinutes` ya calculado, que es lo que el agente iba a querer
// sacar de ellas.
function compactTask(t) {
  if (!t || typeof t !== 'object' || t.id == null) return t
  const { project, sessions, createdBy, contentPiece, ...task } = t
  return {
    ...task,
    ...(project ? { project: { id: project.id, name: project.name } } : {}),
    ...(createdBy ? { createdBy: createdBy.name ?? null } : {}),
    ...(contentPiece ? { contentPieceId: contentPiece.id } : {}),
    workedMinutes: taskMinutes(t),
  }
}

// Minutos efectivos de una tarea: la fórmula única de lib/timeMetrics.js (era una copia
// con la regla vieja de tope de 8 h por tarea). Las tareas llegan con sus sesiones
// (`taskInclude`), que el recorte saca después de usarlas acá.
const { taskMins: taskMinutes } = require('../lib/timeMetrics')

// Aplica el recorte a lo que devolvió un endpoint, según el `shape` que declara la
// tool: una tarea, un array de tareas, o un objeto con arrays de tareas adentro
// (la jornada de hoy). Lo llama `runTool` de server.js.
const SHAPERS = {
  task:  data => compactTask(data),
  tasks: data => (Array.isArray(data) ? data.map(compactTask) : data),
  taskLists: data => {
    if (!data || typeof data !== 'object') return data
    const out = { ...data }
    for (const [key, value] of Object.entries(out)) {
      if (Array.isArray(value) && value.some(v => v && typeof v === 'object' && v.id != null && 'status' in v)) {
        out[key] = value.map(compactTask)
      }
    }
    return out
  },
}

function shapeResult(shape, data) {
  const shaper = SHAPERS[shape]
  return shaper ? shaper(data) : data
}

// Versión corta de un proyecto para `list_projects` (ver el comentario de la tool).
// Se queda con lo que un agente usa para trabajar y descarta la configuración de la
// ficha (links, redes, integrationDefaults, URLs protegidas de canibalización,
// secciones del informe, timestamps) y los avatares del equipo.
function compactProject(p) {
  if (p.locked) return { id: p.id, name: p.name, locked: true, note: 'Proyecto privado: no formás parte del equipo' }
  const open = p.taskCounts
    ? Object.fromEntries(Object.entries(p.taskCounts).filter(([k, v]) => v > 0 && k !== 'COMPLETED_WEEK'))
    : null
  return {
    id: p.id,
    name: p.name,
    ...(p.websiteUrl ? { websiteUrl: p.websiteUrl } : {}),
    ...(p.starred ? { starred: true } : {}),
    ...(p.isPrivate ? { isPrivate: true } : {}),
    ...(p.monthlyHours ? { monthlyHours: p.monthlyHours } : {}),
    services: (p.services ?? []).map(s => ({ id: s.service?.id ?? s.serviceId, name: s.service?.name })),
    team: (p.members ?? []).map(m => m.user?.name).filter(Boolean),
    integrations: (p.integrations ?? []).map(i => i.type),
    ...(open && Object.keys(open).length ? { openTasks: open } : {}),
  }
}

// Versión para agentes de `GET /projects/:id/meetings` (ver `project_meetings_list`):
// sin la lista de miembros del workspace ni avatares, con el nombre del
// responsable de cada to-do resuelto, y sin la transcripción salvo que se pida.
function compactMeetings({ members = [], meetings, total }, { includeTranscript } = {}) {
  const nameById = new Map(members.map(m => [m.id ?? m.userId, m.name]))
  return {
    total,
    meetings: meetings.map(m => ({
      id: m.id,
      date: m.date,
      ...(m.title ? { title: m.title } : {}),
      type: m.type,
      status: m.running ? 'running' : m.endedAt ? 'finished' : m.started ? 'started' : 'not_started',
      ...(m.durationMins != null ? { durationMins: m.durationMins } : {}),
      participants: (m.participants ?? []).map(p => p.name).filter(Boolean),
      notes: m.notes || null,
      aiSummary: m.aiSummary || null,
      ...(includeTranscript
        ? { aiTranscript: m.aiTranscript || null }
        : (m.aiTranscript ? { hasTranscript: true } : {})),
      todos: (m.todos ?? []).map(t => ({
        id: t.id,
        title: t.title,
        done: t.done,
        ...(t.ownerId ? { ownerId: t.ownerId, owner: nameById.get(t.ownerId) ?? null } : { owner: null }),
        ...(t.task ? { taskId: t.task.id, taskStatus: t.task.status } : {}),
      })),
    })),
  }
}

// WhatsApp: sin projectId es el de Ventas; con projectId, el del proyecto (Fase 5
// de "WhatsApp por proyecto", docs/claude/whatsapp.md). Un solo prefijo de tools
// para los dos: guide.js agrupa por `startsWith('whatsapp_')`.
const WA_PROJECT_ID = z.number().int().optional().describe('ID del proyecto cuyo WhatsApp querés usar (ver list_projects). Sin él: el WhatsApp de Ventas de la agencia.')

function waPath(projectId, sub) {
  return projectId == null ? `/whatsapp${sub}` : `/whatsapp-proyectos/projects/${projectId}${sub}`
}

// Lo que acepta PUT /bot, sacado de lo que devuelve GET /bot. El PUT reemplaza
// la config (un campo que falta queda en false/null), así que las tools que
// cambian una parte leen, combinan y guardan todo.
const BOT_CONFIG_FIELDS = [
  'enabled', 'onlyNewConversations', 'agentWaitMins', 'prompt', 'blockedWords', 'escalationWords', 'examples',
  'handoffMessage', 'model', 'scheduleMode', 'schedule', 'outOfHoursMessage', 'stopOnHumanReply', 'monthlyCostCapUsd',
]

function botConfigBody(config) {
  const body = {}
  for (const key of BOT_CONFIG_FIELDS) if (config?.[key] !== undefined) body[key] = config[key]
  return body
}

const tools = [
  // ── Identidad ────────────────────────────────────────────────────────────
  // (bliss_guide, la otra tool "de arranque", no pega a la API: se registra
  // aparte en server.js a partir de mcp/guide.js)
  {
    name: 'whoami',
    description: 'Quién sos VOS como agente (`agent`: tu nombre, tu rol, qué hace tu trabajo y en qué proyectos te sumaron al equipo) y quién es la persona dueña de tu token (nombre, email, rol de equipo), si es admin/owner del workspace y a qué módulos tiene acceso (moduleAccess: marketing, contenido, ventas, rrhh, eos, gamification). Llamala al empezar: te dice tu identidad, tus cuentas y qué tools vas a poder usar.',
    inputSchema: {},
    request: () => ({ method: 'GET', path: '/auth/me' }),
  },

  // ── Proyectos ────────────────────────────────────────────────────────────
  {
    name: 'list_projects',
    description: 'Lista todos los proyectos activos del workspace (nombre, servicios contratados con su id, equipo, integraciones conectadas, tareas abiertas, sitio web). Punto de entrada: casi todas las demás tools necesitan un projectId de acá. Por default devuelve la versión corta; `detail: "full"` trae la ficha completa de cada proyecto (links, redes, configuración) y pesa unas 10 veces más — pedila solo si necesitás un campo que la corta no trae.',
    inputSchema: {
      detail: z.enum(['compact', 'full']).optional().describe('compact (default) = lo necesario para trabajar; full = la ficha completa de cada proyecto'),
    },
    // La única tool con post-proceso de la respuesta: `GET /projects` devuelve la
    // ficha completa de cada proyecto (~300KB en un workspace con 30 cuentas) porque
    // es lo que necesita la grilla de Mis Proyectos. Un agente paga cada campo en
    // tokens de contexto, y de todo eso usa el id, el nombre y los servicios. Se
    // recorta acá y no con un `?fields=` en el endpoint para no cambiarle la
    // respuesta al frontend, que sí usa el resto.
    run: async ({ detail }, call) => {
      const res = await call('GET', '/projects')
      if (detail === 'full' || res.status >= 400 || !Array.isArray(res.data)) return res
      return { status: res.status, data: res.data.map(compactProject) }
    },
  },

  // ── Marketing: lectura ───────────────────────────────────────────────────
  {
    name: 'project_connections',
    description: 'Estado de las fuentes de datos de un proyecto: qué está conectado, qué se venció y qué nunca se conectó (Google Analytics, Search Console, Google Ads, Meta Ads, Instagram, TikTok, LinkedIn, Facebook, YouTube, sitio web), con el link exacto de la app donde la persona lo conecta. Usala cuando una tool de Marketing devuelve "sin datos": muchas veces no es que no haya datos, es que falta la conexión. Sin `projectId` devuelve solo lo que falta en cada proyecto activo del workspace — si eso te vuelve mucho, pedí `state: "expired"`, que es lo urgente. Conectar requiere pasar por el navegador (OAuth): vos no podés hacerlo, pasale el link a la persona. Nota: `expiresAt` solo aparece si es una fecha FUTURA (un plazo real); el vencimiento del token que se renueva solo no se informa, porque no hay nada que hacer con él.',
    inputSchema: {
      projectId: z.number().int().optional().describe('Un proyecto puntual (con todas sus fuentes, conectadas incluidas). Sin esto, lo que falta en todo el workspace.'),
      state: z.enum(['all', 'pending', 'expired', 'missing']).optional().describe('Qué fuentes devolver. "expired" = solo las que se cayeron (lo urgente y lo más liviano), "missing" = las que nunca se conectaron, "pending" = las dos (default sin projectId), "all" = todas (default con projectId).'),
    },
    request: ({ projectId, state }) => ({ method: 'GET', path: '/marketing/connections', query: { projectId, state } }),
  },
  {
    name: 'marketing_health_score',
    description: 'Score compuesto de salud de Marketing de un proyecto: GEO, Keywords, GA4 y PageSpeed.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/health-score` }),
  },
  {
    name: 'marketing_analytics',
    description: 'Datos de Google Analytics 4 (sesiones, conversiones, etc.) de un proyecto en un rango de fechas.',
    inputSchema: {
      ...projectIdParam,
      startDate: z.string().optional().describe('YYYY-MM-DD'),
      endDate:   z.string().optional().describe('YYYY-MM-DD'),
    },
    request: ({ projectId, startDate, endDate }) => ({
      method: 'GET',
      path: `/marketing/projects/${projectId}/analytics`,
      query: { startDate, endDate },
    }),
  },
  {
    name: 'marketing_search_console',
    description: 'Datos de Google Search Console (clicks, impresiones, posición, CTR) de un proyecto.',
    inputSchema: {
      ...projectIdParam,
      startDate: z.string().optional().describe('YYYY-MM-DD'),
      endDate:   z.string().optional().describe('YYYY-MM-DD'),
      compare:   z.boolean().optional().describe('Si true, incluye comparación vs el período anterior'),
    },
    request: ({ projectId, startDate, endDate, compare }) => ({
      method: 'GET',
      path: `/marketing/projects/${projectId}/search-console`,
      query: { startDate, endDate, compare },
    }),
  },
  {
    name: 'marketing_search_console_query_pages',
    description: 'Para una query puntual de Search Console, qué páginas del sitio rankearon por ella (drill-down).',
    inputSchema: {
      ...projectIdParam,
      query: z.string().describe('La query exacta de Search Console a desglosar'),
      startDate: z.string().optional().describe('YYYY-MM-DD, default últimos 28 días'),
      endDate:   z.string().optional().describe('YYYY-MM-DD'),
    },
    request: ({ projectId, query, startDate, endDate }) => ({
      method: 'GET',
      path: `/marketing/projects/${projectId}/search-console/query-pages`,
      query: { query, startDate, endDate },
    }),
  },
  {
    name: 'marketing_seo_snapshot_get',
    description: 'Snapshot mensual de Search Console ya guardado (dispositivos/países/top queries/top páginas) para un mes puntual.',
    inputSchema: { ...projectIdParam, month: z.string().describe('YYYY-MM') },
    request: ({ projectId, month }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/seo/snapshot/${month}` }),
  },
  {
    name: 'marketing_seo_snapshot_save',
    description: 'Guarda (o regenera) el snapshot mensual de Search Console de un mes puntual — normalmente lo hace el cron de los lunes, esto lo fuerza al momento. Requiere Search Console conectado.',
    inputSchema: { ...projectIdParam, month: z.string().describe('YYYY-MM') },
    request: ({ projectId, month }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/seo/snapshots`, body: { month } }),
  },
  {
    name: 'marketing_seo_ai_insights_get',
    description: 'Últimas sugerencias IA generadas sobre los datos de Search Console de un proyecto (o insight null si nunca se generaron), con fecha de generación y cooldown restante.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/seo/ai-insights` }),
  },
  {
    name: 'marketing_seo_ai_insights_run',
    description: 'Genera (o regenera) sugerencias IA sobre los datos de Search Console de los últimos 30 días. Consume presupuesto de tokens del workspace; tiene cooldown configurable (429 con waitMins si se pide muy seguido). Requiere Search Console conectado.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/seo/ai-insights` }),
  },
  {
    name: 'marketing_domain_rating',
    description: 'Domain Rating (autoridad de dominio, Ahrefs) cacheado del proyecto.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/domain-rating` }),
  },
  {
    name: 'marketing_domain_rating_refresh',
    description: 'Fuerza una actualización del Domain Rating (Ahrefs, endpoint gratuito) de un proyecto. Requiere websiteUrl configurado.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/domain-rating/refresh` }),
  },
  {
    name: 'marketing_keywords',
    description: 'Lista las keywords trackeadas de un proyecto con su posición actual.',
    inputSchema: { ...projectIdParam, country: z.string().optional() },
    request: ({ projectId, country }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/keywords`, query: { country } }),
  },
  {
    name: 'marketing_keyword_suggest',
    description: 'Sugiere keywords para empezar a trackear: top 25 queries del mes en Search Console, marcando cuáles ya están trackeadas. Requiere Search Console conectado.',
    inputSchema: { ...projectIdParam, country: z.string().optional() },
    request: ({ projectId, country }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/keywords/suggest`, query: { country } }),
  },
  {
    name: 'marketing_keyword_heatmap',
    description: 'Historial completo de posición mes a mes de todas las keywords trackeadas de un proyecto (todo el histórico guardado, sin recortar).',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/keywords/heatmap` }),
  },
  {
    name: 'marketing_keyword_history_batch',
    description: 'Historial de posición/clicks/impresiones de todas las keywords trackeadas, de a N meses (para graficar evolución).',
    inputSchema: { ...projectIdParam, months: z.number().int().optional().describe('Default 6, tope 12') },
    request: ({ projectId, months }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/keywords/history-batch`, query: { months } }),
  },
  {
    name: 'marketing_keyword_history',
    description: 'Historial completo de ranking de UNA keyword trackeada, más su análisis IA si ya se generó.',
    inputSchema: { ...projectIdParam, kwId: z.number().int().describe('ID de la keyword trackeada, ver marketing_keywords') },
    request: ({ projectId, kwId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/keywords/${kwId}/history` }),
  },
  {
    name: 'marketing_keyword_analysis_run',
    description: 'Genera (o regenera) el análisis IA de una keyword trackeada. Cooldown de 1h (429 con waitMins si se pide antes).',
    inputSchema: { ...projectIdParam, kwId: z.number().int() },
    request: ({ projectId, kwId }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/keywords/${kwId}/analysis` }),
  },
  {
    name: 'marketing_keyword_serp_get',
    description: 'Snapshot SERP más reciente de una keyword (posición, features, competidores, "People Also Ask", "Related Searches"). Si tiene más de 24hs, dispara una captura nueva automáticamente, que CONSUME una búsqueda de SerpAPI (cuota mensual limitada) — para ver varias keywords de una sin gastar nada, usá marketing_keyword_serp_batch. Requiere SERP_API_KEY configurado en el servidor.',
    inputSchema: { ...projectIdParam, kwId: z.number().int() },
    request: ({ projectId, kwId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/keywords/${kwId}/serp` }),
  },
  {
    name: 'marketing_keyword_serp_refresh',
    description: 'Fuerza una nueva captura SERP de una keyword aunque la última sea reciente. Cooldown de 15 min (429 con waitMins si se pide antes). Requiere SERP_API_KEY configurado.',
    inputSchema: { ...projectIdParam, kwId: z.number().int() },
    request: ({ projectId, kwId }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/keywords/${kwId}/serp/refresh` }),
  },
  {
    name: 'marketing_keyword_serp_batch',
    description: 'Último snapshot SERP (posición, features, competidores) de TODAS las keywords trackeadas de un proyecto en una sola consulta (ventana de 45 días, que es la cadencia del cron mensual). NO consume búsquedas de SerpAPI: sólo lee lo guardado.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/keywords/serp-batch` }),
  },
  {
    name: 'marketing_remove_keyword',
    description: 'Deja de trackear una keyword (borra el TrackedKeyword y su historial de ranking). No hay endpoint de "editar": para cambiar el texto de una keyword hay que borrar esta con esta tool y agregar una nueva con marketing_add_keyword.',
    inputSchema: { ...projectIdParam, kwId: z.number().int().describe('ID de la keyword trackeada, ver marketing_keywords') },
    request: ({ projectId, kwId }) => ({ method: 'DELETE', path: `/marketing/projects/${projectId}/keywords/${kwId}` }),
  },
  {
    name: 'marketing_seo_opportunities',
    description: 'Oportunidades SEO en vivo: keywords en "striking distance", páginas en decadencia y de bajo CTR.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/seo/opportunities` }),
  },
  {
    name: 'marketing_seo_action_plan',
    description: 'Plan de acción SEO: agrega hallazgos de GEO audit + Canibalización + PageSpeed + oportunidades en un solo listado priorizado, cruzado con las keywords objetivo/URLs prioritarias del brief seo_sem.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/seo/action-plan` }),
  },
  ...NETWORKS.map(network => ({
    name: `marketing_${network}`,
    description: `Métricas del mes actual de ${network} (seguidores, engagement, mejores posts) para un proyecto.`,
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/${network}` }),
  })),
  {
    name: 'marketing_meta_ads',
    description: 'Datos de Meta Ads (gasto, clicks, CTR) de un proyecto.',
    inputSchema: { ...projectIdParam, datePreset: z.string().optional().describe('ej. last_30d, this_month') },
    request: ({ projectId, datePreset }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/meta-ads`, query: { datePreset } }),
  },
  {
    name: 'marketing_google_ads',
    description: 'Datos de Google Ads (gasto, clicks, CTR) de un proyecto.',
    inputSchema: { ...projectIdParam, datePreset: z.string().optional() },
    request: ({ projectId, datePreset }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/google-ads`, query: { datePreset } }),
  },
  {
    name: 'marketing_chatgpt_ads',
    description: 'Datos de ChatGPT Ads (gasto, impresiones, clicks, CTR, conversiones) de un proyecto.',
    inputSchema: { ...projectIdParam, datePreset: z.string().optional().describe('ej. last_30d, this_month') },
    request: ({ projectId, datePreset }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/chatgpt-ads`, query: { datePreset } }),
  },
  {
    name: 'marketing_competitors',
    description: 'Lista los competidores trackeados (Instagram/LinkedIn/Facebook) de un proyecto, con seguidores nuevos del mes.',
    inputSchema: { ...projectIdParam, platform: z.enum(['instagram', 'linkedin', 'facebook']).optional() },
    request: ({ projectId, platform }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/competitors`, query: { platform } }),
  },
  {
    name: 'marketing_objectives_progress',
    description: 'Progreso de los objetivos de marketing de un proyecto (target vs real, % cumplido).',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/objectives/progress` }),
  },
  {
    name: 'marketing_reports_list',
    description: 'Lista los informes mensuales (ya generados o no) de un proyecto.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/reports` }),
  },
  {
    name: 'marketing_report_get',
    description: 'Obtiene el informe mensual de un proyecto para un mes puntual (datos + análisis IA, si ya fue generado).',
    inputSchema: { ...projectIdParam, month: z.string().describe('YYYY-MM') },
    request: ({ projectId, month }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/reports/${month}` }),
  },
  {
    name: 'marketing_geo_audits_list',
    description: 'Lista las auditorías GEO (visibilidad en IA) ya corridas, opcionalmente filtradas por proyecto.',
    inputSchema: { projectId: z.number().int().optional() },
    request: ({ projectId }) => ({ method: 'GET', path: '/marketing/geo/audits', query: { projectId } }),
  },
  {
    name: 'marketing_geo_audit_get',
    description: 'Detalle completo de una auditoría GEO: score, 6 componentes, hallazgos.',
    inputSchema: { auditId: z.number().int() },
    request: ({ auditId }) => ({ method: 'GET', path: `/marketing/geo/audits/${auditId}` }),
  },
  {
    name: 'marketing_geo_audit_delete',
    description: 'Elimina una auditoría GEO.',
    inputSchema: { auditId: z.number().int() },
    request: ({ auditId }) => ({ method: 'DELETE', path: `/marketing/geo/audits/${auditId}` }),
  },
  {
    name: 'marketing_geo_audit_llms_txt',
    description: 'Genera un archivo llms.txt estándar a partir de una auditoría GEO ya completada. Consume presupuesto de tokens del workspace.',
    inputSchema: { auditId: z.number().int() },
    request: ({ auditId }) => ({ method: 'GET', path: `/marketing/geo/audits/${auditId}/llms-txt` }),
  },
  {
    name: 'marketing_geo_audit_schema',
    description: 'Genera JSON-LD de Schema.org sugerido para los tipos que faltan en TODAS las páginas rastreadas por la auditoría GEO (resolviendo subtipos: un sitio con `AutoRental` ya tiene LocalBusiness y Organization). El resultado queda cacheado en la auditoría — llamadas repetidas no vuelven a consumir tokens. **Los datos duros salen del brief del proyecto o no salen**: lo que el equipo no cargó viene como placeholder `{{ASI}}` para que lo complete una persona, y `aggregateRating`/`reviewCount`/`Review` no se generan nunca (Google exige que las reseñas sean reales y verificables; inventarlas expone al sitio a una acción manual). Un placeholder no es un error del generador: es un dato que falta cargar.',
    inputSchema: { auditId: z.number().int() },
    request: ({ auditId }) => ({ method: 'POST', path: `/marketing/geo/audits/${auditId}/schema` }),
  },
  {
    name: 'marketing_geo_audit_link_task',
    description: 'Vincula una tarea YA CREADA (con task_create, en el mismo proyecto de la auditoría) a un hallazgo puntual de una auditoría GEO, por su índice en la lista de findings.',
    inputSchema: {
      auditId: z.number().int(),
      itemIndex: z.number().int().describe('Índice del hallazgo dentro de los findings de la auditoría (ver marketing_geo_audit_get)'),
      taskId: z.number().int().describe('ID de una tarea ya creada en el proyecto de la auditoría'),
    },
    request: ({ auditId, itemIndex, taskId }) => ({
      method: 'POST',
      path: `/marketing/geo/audits/${auditId}/findings/${itemIndex}/task`,
      body: { taskId },
    }),
  },
  {
    name: 'marketing_geo_competitor_run',
    description: 'Corre el diagnóstico GEO sobre el sitio de un COMPETIDOR y lo compara con el del proyecto: score y 6 componentes lado a lado, y qué señales on-page tiene uno y le falta al otro (schema, FAQ, autoría, bots de IA bloqueados, sitemap, etc.). Pasá `competitorId` (un competidor ya cargado en Visibilidad IA, con dominio) o `url` (+ `name` opcional). El proyecto tiene que tener su URL cargada. Consume presupuesto de tokens de IA. Async: devuelve un auditId; consultá con marketing_geo_competitor_get hasta status completed/failed. Una sola comparación en curso por proyecto (409).',
    inputSchema: {
      ...projectIdParam,
      competitorId: z.number().int().optional().describe('ID de un competidor de Visibilidad IA (ver marketing_visibility_competitors_list)'),
      url: z.string().optional().describe('URL del sitio del competidor, si no está cargado como competidor'),
      name: z.string().optional().describe('Nombre del competidor (por defecto, el dominio)'),
    },
    request: ({ projectId, competitorId, url, name }) => ({
      method: 'POST', path: `/marketing/projects/${projectId}/geo/competitor-audits`, body: { competitorId, url, name },
    }),
  },
  {
    name: 'marketing_geo_competitors_list',
    description: 'Lista las comparaciones GEO contra competidores de un proyecto (las últimas 20).',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/geo/competitor-audits` }),
  },
  {
    name: 'marketing_geo_competitor_get',
    description: 'Detalle de una comparación GEO con un competidor. `comparison.scores`: score y componentes de cada lado (el propio es el último diagnóstico completado al momento de comparar, ver `ownAudit.createdAt`; null si nunca se corrió). `comparison.signals.rows`: cada señal con `own`/`competitor`/`advantage`; las filas con `advantage: "competitor"` traen `task`, un título de tarea listo para crear en el proyecto. `findings` son los puntos débiles del sitio del competidor según la IA.',
    inputSchema: { ...projectIdParam, auditId: z.number().int() },
    request: ({ projectId, auditId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/geo/competitor-audits/${auditId}` }),
  },
  {
    name: 'marketing_geo_competitor_delete',
    description: 'Elimina una comparación GEO con un competidor.',
    inputSchema: { ...projectIdParam, auditId: z.number().int() },
    request: ({ projectId, auditId }) => ({ method: 'DELETE', path: `/marketing/projects/${projectId}/geo/competitor-audits/${auditId}` }),
  },

  // ── SEO: Canibalización, Content Brief, On-Page Audit, Content Gap ────────
  // Las 4 corren análisis propios (async salvo canibalización) y comparten la
  // misma forma run/list/get/delete.
  {
    name: 'marketing_cannibal_run',
    description: 'Dispara un análisis de canibalización SEO (keywords que compiten entre sí entre páginas del propio sitio) usando datos de Search Console. Separa conflictos por idioma (URLs de otro idioma para la misma query salen como hallazgo de hreflang aparte) y aísla URLs indexadas por error (parámetros, feeds, paginación, slugs numéricos).',
    inputSchema: {
      ...projectIdParam,
      dateRange: z.enum(['30d', '90d', '180d']).optional().describe('Default 90d'),
      language: z.string().optional().describe('Código de idioma detectado (ej. "en", "pt", "default") para restringir el análisis a ese idioma únicamente; omitir para analizar todos los idiomas y detectar hreflang'),
    },
    request: ({ projectId, dateRange, language }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/cannibal`, body: { dateRange, language } }),
  },
  {
    name: 'marketing_cannibal_list',
    description: 'Lista los reportes de canibalización SEO ya generados de un proyecto.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/cannibal` }),
  },
  {
    name: 'marketing_cannibal_get',
    description: 'Detalle de un reporte de canibalización SEO. `conflicts` son los que siguen PENDIENTES; aparte vienen `resolvedConflicts` (los que el equipo marcó a mano), `fixedLiveConflicts` (los que el sitio ya resolvió: se pidieron las URLs durante el análisis y redirigen, dan 404 o están noindex — no hay nada que hacer, solo falta que Search Console se ponga al día), `brandQueries` (búsquedas de marca: NO son canibalización, ahí no se consolida ni se canonicaliza), `hreflangIssues` (ya verificados contra las etiquetas reales de las páginas) y `indexedByMistake`. Cada URL de un conflicto trae su estado en vivo en `live` (`status`, `state`, `fixed`, `target`): **si una URL dice `fixed`, no la recomiendes como trabajo pendiente**. Y si el conflicto trae `live.warning`, la URL principal sugerida es justo la que redirige — revisá hacia dónde consolidar antes de actuar.',
    inputSchema: { ...projectIdParam, reportId: z.number().int() },
    request: ({ projectId, reportId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/cannibal/${reportId}` }),
  },
  {
    name: 'marketing_cannibal_delete',
    description: 'Elimina un reporte de canibalización SEO.',
    inputSchema: { ...projectIdParam, reportId: z.number().int() },
    request: ({ projectId, reportId }) => ({ method: 'DELETE', path: `/marketing/projects/${projectId}/cannibal/${reportId}` }),
  },
  {
    name: 'marketing_cannibal_resolutions_list',
    description: 'Lista los conflictos de canibalización que el equipo ya marcó como resueltos en un proyecto, con la acción aplicada (301, canonical, noindex...), la nota, la fecha y quién lo marcó. Incluye los que volvieron a aparecer: `status:"reopened"` con `reopenEvidence` (las URLs que volvieron a competir despues del arreglo).',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/cannibal/resolutions` }),
  },
  {
    name: 'marketing_cannibal_resolve',
    description: 'Marca un conflicto de canibalización como resuelto: deja de aparecer en la lista de conflictos y en Prioridades, sin tener que correr el análisis de nuevo. Se reabre solo si Search Console muestra que las URLs volvieron a competir DESPUÉS de `resolvedAt` (el análisis mira 30/90/180 días hacia atrás, así que el conflicto sigue apareciendo en los datos un tiempo después del arreglo — eso es normal y no significa que no se arregló). Usalo cuando el arreglo ya está hecho y verificado, no para ocultar algo pendiente.',
    inputSchema: {
      ...projectIdParam,
      query: z.string().describe('La keyword del conflicto, igual a como viene en marketing_cannibal_get'),
      language: z.string().optional().describe('Idioma del conflicto, igual a como viene en el reporte ("default" si no tiene prefijo de idioma). Default: "default"'),
      action: z.enum(['301', 'canonical', 'noindex', 'diferenciado', 'otro']).optional().describe('Qué se hizo. "diferenciado" = se cambió el contenido/intención de las páginas en vez de consolidarlas. Default: "otro"'),
      note: z.string().optional().describe('Nota corta de qué se hizo, ej. "301 de /blog/alquiler-autos hacia /alquiler-autos" (máx 500 caracteres)'),
      resolvedAt: z.string().optional().describe('Fecha del arreglo en ISO (YYYY-MM-DD). Puede ser anterior a hoy si se arregló antes; nunca futura. Default: ahora. Es la fecha contra la que se verifica si el conflicto volvió, así que poner la fecha real importa'),
      mainUrl: z.string().optional().describe('URL que quedó como principal'),
      urls: z.array(z.string()).optional().describe('URLs que competían en el conflicto (las del reporte), para el historial'),
    },
    request: ({ projectId, query, language, action, note, resolvedAt, mainUrl, urls }) => ({
      method: 'POST',
      path: `/marketing/projects/${projectId}/cannibal/resolutions`,
      body: { query, language, action, note, resolvedAt, mainUrl, urls },
    }),
  },
  {
    name: 'marketing_cannibal_unresolve',
    description: 'Desmarca un conflicto de canibalización resuelto: vuelve a la lista de conflictos abiertos. Usalo si el arreglo se revirtió o si se marcó por error.',
    inputSchema: { ...projectIdParam, resolutionId: z.number().int().describe('ID de la resolución (ver marketing_cannibal_resolutions_list)') },
    request: ({ projectId, resolutionId }) => ({ method: 'DELETE', path: `/marketing/projects/${projectId}/cannibal/resolutions/${resolutionId}` }),
  },
  {
    name: 'marketing_cannibal_brand_terms_get',
    description: 'Términos de marca del proyecto para el análisis de canibalización (una búsqueda de marca no es canibalización: no se consolida ni se canonicaliza, solo se verifica que gane la URL esperada), más la URL que debería ganarlas. Con `suggest: true` devuelve además sugerencias sacadas de búsquedas reales de Search Console, con sus impresiones y marcadas como dudosas cuando podrían ser genéricas. Las sugerencias NO están aplicadas: las confirma una persona.',
    inputSchema: { ...projectIdParam, suggest: z.boolean().optional().describe('true para incluir sugerencias desde Search Console (últimos 90 días)') },
    request: ({ projectId, suggest }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/cannibal/brand-terms`, query: suggest ? { suggest: 1 } : undefined }),
  },
  {
    name: 'marketing_cannibal_brand_terms_set',
    description: 'Reemplaza la lista de términos de marca del proyecto y, opcionalmente, la URL que debería ganar las búsquedas de marca. **No lo uses por tu cuenta a partir de las sugerencias: la lista la confirma una persona.** Un término mal cargado saca del análisis una búsqueda real — ojo con las palabras que parecen marca y no lo son (una ciudad, un código de aeropuerto, la keyword del rubro).',
    inputSchema: {
      ...projectIdParam,
      terms: z.array(z.string()).describe('Lista completa de términos de marca (reemplaza la anterior)'),
      brandUrl: z.string().optional().describe('URL que debería ganar las búsquedas de marca (http/https). Omitir o vacío = la home'),
    },
    request: ({ projectId, terms, brandUrl }) => ({ method: 'PUT', path: `/marketing/projects/${projectId}/cannibal/brand-terms`, body: { terms, brandUrl } }),
  },
  {
    name: 'marketing_cannibal_protected_urls_get',
    description: 'Lista las URLs protegidas de un proyecto: el análisis de canibalización nunca les recomienda 301 ni noindex.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/cannibal/protected-urls` }),
  },
  {
    name: 'marketing_cannibal_protected_urls_set',
    description: 'Reemplaza la lista completa de URLs protegidas de un proyecto para el análisis de canibalización.',
    inputSchema: { ...projectIdParam, urls: z.array(z.string()).describe('Lista completa de URLs protegidas (reemplaza la anterior)') },
    request: ({ projectId, urls }) => ({ method: 'PUT', path: `/marketing/projects/${projectId}/cannibal/protected-urls`, body: { urls } }),
  },
  {
    name: 'marketing_blog_inventory',
    description: 'Inventario del blog: las notas con URL publicada (cada una es una pieza de Contenido), con sus clics, impresiones, CTR y posición media de los últimos 28 días, la variación contra los 28 anteriores, sus 5 consultas principales y las alertas de cada una (pierde tráfico = cayeron clics o impresiones; bajó la posición media, informativa; CTR bajo para su posición, con `data.navigational` cuando la mayoría de las consultas son navegacionales; keyword ya asignada a otra nota). Las alertas que el equipo marcó "No aplica" no vienen en `alerts` sino en `dismissedAlerts`. Usalo ANTES de proponer una nota nueva: puede que ya exista una para esa keyword y convenga actualizarla.',
    inputSchema: {
      ...projectIdParam,
      language: z.enum(['es', 'en', 'pt', 'none']).optional().describe('"none" = las que todavía no tienen idioma cargado'),
      status: z.enum(['idea', 'produccion', 'revision', 'aprobacion', 'cambios', 'aprobado', 'programado', 'publicado', 'archivado']).optional(),
      trend: z.enum(['sube', 'baja', 'estable', 'nuevo']).optional().describe('Tendencia de clics contra el período anterior'),
      alert: z.enum(['1', 'dismissed']).optional().describe('"1" = solo las notas con alguna alerta; "dismissed" = solo las que tienen alertas marcadas "No aplica"'),
      q: z.string().optional().describe('Búsqueda por título, URL o keyword'),
      sort: z.enum(['clicks', 'impressions', 'position', 'published', 'title']).optional().describe('Default clicks'),
      dir: z.enum(['asc', 'desc']).optional().describe('Default desc'),
    },
    request: ({ projectId, ...rest }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/blog/inventory`, query: rest }),
  },
  {
    name: 'marketing_blog_refresh',
    description: 'Vuelve a traer de Search Console las métricas de todas las notas del blog del proyecto y recalcula sus alertas. Consume cuota de la API de Google del cliente: hay un mínimo de 10 minutos entre refrescos (con force se saltea). Si no hace falta, leé el inventario tal como está — ya trae la fecha del último refresco.',
    inputSchema: { ...projectIdParam, force: z.boolean().optional() },
    request: ({ projectId, force }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/blog/refresh`, body: { force } }),
  },
  {
    name: 'marketing_blog_import',
    description: 'Importa las entradas YA publicadas del sitio y crea una pieza de Contenido "publicado" por cada una, con su URL, título, fecha e idioma. Dos fuentes: "wordpress" (lee /wp-json/wp/v2/posts — trae título y fecha reales, es la preferida si el sitio es WordPress) o "sitemap". Es idempotente: lo que ya está cargado no se duplica. Corré SIEMPRE primero con dryRun:true y mostrale al usuario qué se va a crear.',
    inputSchema: {
      ...projectIdParam,
      source: z.enum(['wordpress', 'sitemap']).optional().describe('Default wordpress'),
      url: z.string().optional().describe('Raíz del sitio, o URL del sitemap. Sin esto se usa el sitio configurado en el proyecto'),
      filter: z.string().optional().describe('Sólo las URLs que contengan este texto, ej. "/blog/"'),
      defaultLanguage: z.enum(['es', 'en', 'pt']).optional().describe('Idioma de las URLs sin prefijo de idioma en la ruta'),
      dryRun: z.boolean().optional().describe('true = devuelve qué se importaría sin crear nada'),
    },
    request: ({ projectId, ...body }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/blog/import`, body }),
  },
  {
    name: 'marketing_blog_note_get',
    description: 'Ficha SEO de una nota del blog (una pieza de Contenido): URL, idioma, keywords, traducciones y sus métricas de Search Console.',
    inputSchema: { ...projectIdParam, pieceId: z.number().int() },
    request: ({ projectId, pieceId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/blog/notes/${pieceId}` }),
  },
  {
    name: 'marketing_blog_note_update',
    description: 'Carga o corrige los datos SEO de una nota del blog: URL publicada, idioma, keyword principal y keywords secundarias. Cargarle la URL a una pieza de Contenido es lo que la suma al inventario; mandar publishedUrl vacío la saca. No toca el resto de la pieza (título, estado, copy): eso es de Contenido.',
    inputSchema: {
      ...projectIdParam,
      pieceId: z.number().int(),
      publishedUrl: z.string().optional().describe('URL publicada de la nota (http/https). Es lo que permite cruzarla con Search Console. "" la borra'),
      language: z.enum(['es', 'en', 'pt', '']).optional().describe('Idioma de la nota. "" lo borra'),
      seoKeyword: z.string().optional().describe('Keyword principal que la nota busca rankear. "" la borra'),
      seoKeywords: z.array(z.string()).optional().describe('Keywords secundarias (máx. 10). Reemplaza la lista completa'),
    },
    request: ({ projectId, pieceId, ...body }) => ({ method: 'PATCH', path: `/marketing/projects/${projectId}/blog/notes/${pieceId}`, body }),
  },
  {
    name: 'marketing_blog_translation_link',
    description: 'Marca dos notas como traducciones de la misma nota (la versión en español y la misma nota en inglés, por ejemplo). Si alguna ya estaba vinculada a otras, los grupos se fusionan.',
    inputSchema: { ...projectIdParam, pieceId: z.number().int(), otherPieceId: z.number().int().describe('La otra versión de la misma nota') },
    request: ({ projectId, pieceId, otherPieceId }) => ({
      method: 'POST', path: `/marketing/projects/${projectId}/blog/notes/${pieceId}/translations`, body: { pieceId: otherPieceId },
    }),
  },
  {
    name: 'marketing_blog_translation_unlink',
    description: 'Saca una nota de su grupo de traducciones.',
    inputSchema: { ...projectIdParam, pieceId: z.number().int() },
    request: ({ projectId, pieceId }) => ({ method: 'DELETE', path: `/marketing/projects/${projectId}/blog/notes/${pieceId}/translations` }),
  },
  // ── Enlaces (backlinks) ─────────────────────────────────────────────────────
  // La fuente es PROPIA: no hay API paga de backlinks conectada. Los datos entran por
  // carga manual, por un CSV exportado de Ahrefs/Semrush/Search Console, o por un
  // agente que los leyó donde el cliente ya paga. Lo que agrega BlissTracker es
  // VIGILAR lo conseguido: el verificador va a la página y chequea si el <a href>
  // sigue puesto.
  {
    name: 'marketing_backlinks_list',
    description: 'Los enlaces entrantes cargados de un proyecto: qué página nos enlaza, con qué anchor, si es dofollow, el estado del último chequeo y cuándo fue. Incluye los contadores por estado y el último job de verificación.',
    inputSchema: {
      ...projectIdParam,
      status: z.enum(['sin_verificar', 'activo', 'perdido', 'roto', 'redirigido', 'no_verificable']).optional(),
      domain: z.string().optional().describe('Filtra por el dominio que nos enlaza'),
      source: z.enum(['manual', 'csv_ahrefs', 'csv_semrush', 'csv_gsc', 'agent', 'prospect']).optional().describe('De dónde salió la fila'),
      q:      z.string().optional().describe('Búsqueda por URL, dominio o anchor'),
      page:   z.number().int().optional(),
      limit:  z.number().int().optional(),
    },
    request: ({ projectId, ...rest }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/backlinks`, query: rest }),
  },
  {
    name: 'marketing_backlink_checks',
    description: 'Historial de verificación de UN enlace, del más nuevo al más viejo: cuándo se chequeó, si el enlace estaba, con qué anchor y qué rel, y el status HTTP. Es lo que responde "cuándo se cayó y con qué texto estaba puesto" — el historial es append-only, nunca se pisa.',
    inputSchema: { ...projectIdParam, backlinkId: z.number().int() },
    request: ({ projectId, backlinkId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/backlinks/${backlinkId}/checks` }),
  },
  {
    name: 'marketing_backlinks_profile',
    description: 'El perfil de enlaces: contadores vivos (activos, dominios de referencia, dofollow, perdidos), el Domain Rating del sitio, la serie mensual y las lecturas externas cargadas. La BRECHA entre lo que reporta la herramienta externa y nuestro inventario es el dato importante: dice cuánto del perfil real está cargado.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/backlinks/profile` }),
  },
  {
    name: 'marketing_backlink_prospects_list',
    description: 'Sitios que enlazan a la competencia y todavía evaluamos o estamos trabajando: a cuántos competidores enlaza cada uno, su autoridad, el veredicto y en qué etapa del pipeline está. USO INTERNO: nada de esto se publica nunca al cliente. `view: "oportunidades"` trae las conseguibles que todavía no tenemos; `view: "pipeline"`, todo lo que está en marcha.',
    inputSchema: {
      ...projectIdParam,
      verdict:       z.enum(['sin_evaluar', 'conseguible', 'no_conseguible', 'no_vale_la_pena']).optional(),
      pipeline:      z.enum(['sin_empezar', 'contactado', 'negociando', 'conseguido', 'descartado']).optional(),
      alreadyLinked: z.enum(['1', '0']).optional().describe('"1" = sólo los dominios que YA nos enlazan'),
      competitor:    z.string().optional().describe('Sólo los que enlazan a este competidor'),
      view:          z.enum(['oportunidades', 'pipeline']).optional(),
      q:             z.string().optional(),
      page:          z.number().int().optional(),
      limit:         z.number().int().optional(),
    },
    request: ({ projectId, ...rest }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/backlinks/prospects`, query: rest }),
  },
  {
    name: 'marketing_backlinks_jobs',
    description: 'Los últimos jobs de verificación y de clasificación IA del proyecto. Mirá esto antes de disparar uno: si hay alguno corriendo, el nuevo se rechaza.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/backlinks/jobs` }),
  },
  {
    name: 'marketing_backlinks_job_get',
    description: 'Estado de un job de enlaces (verificación o clasificación): pending | running | completed | failed, con el progreso en vivo mientras corre y los resultados al terminar. Los dos son asíncronos: se dispara, se devuelve el jobId y se consulta acá.',
    inputSchema: { ...projectIdParam, jobId: z.number().int() },
    request: ({ projectId, jobId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/backlinks/jobs/${jobId}` }),
  },
  {
    name: 'marketing_backlink_add',
    description: 'Carga uno o varios enlaces entrantes (acepta un objeto o un array, para cargar 20 leídos en Ahrefs de una sola vez). `sourceUrl` es la página que NOS enlaza. `firstSeenAt` es lo que define "conseguido este mes" en el informe del cliente: cargalo si lo sabés, y NO lo inventes con la fecha de hoy para un enlace viejo (inflaría el mes). El enlace nace "sin_verificar" y el verificador resuelve el resto.',
    inputSchema: {
      ...projectIdParam,
      sourceUrl:    z.string().optional().describe('La página que nos enlaza (requerido si no mandás `items`)'),
      targetUrl:    z.string().optional().describe('A qué URL NUESTRA apunta; lo completa el verificador si no lo sabés'),
      anchor:       z.string().optional(),
      linkType:     z.enum(['follow', 'nofollow', 'sponsored', 'ugc', 'unknown']).optional(),
      placement:    z.enum(['editorial', 'directorio', 'guest_post', 'foro', 'prensa', 'perfil', 'otro']).optional(),
      domainRating: z.number().optional().describe('DR/DA del sitio que nos enlaza, tal como lo leíste'),
      traffic:      z.number().int().optional(),
      language:     z.string().optional(),
      firstSeenAt:  z.string().optional().describe('YYYY-MM-DD: cuándo apareció el enlace'),
      verifiable:   z.boolean().optional().describe('false para las filas del reporte de Search Console, que agregan por dominio y no traen la URL real'),
      notes:        z.string().optional(),
      items:        z.array(z.record(z.any())).optional().describe('Varios enlaces de una vez, cada uno con los campos de arriba'),
    },
    request: ({ projectId, items, ...one }) => ({
      method: 'POST', path: `/marketing/projects/${projectId}/backlinks`,
      body:   items?.length ? items : one,
    }),
  },
  {
    name: 'marketing_backlink_update',
    description: 'Corrige un enlace ya cargado. Mandar `status` es un acto deliberado ("yo lo vi, está puesto") y SELLA el estado: el verificador no lo vuelve a pisar — es la salida para los sitios que inyectan el enlace por JavaScript, que nuestro lector no puede ver. `unlockStatus: true` devuelve el enlace al verificador.',
    inputSchema: {
      ...projectIdParam,
      backlinkId:   z.number().int(),
      status:       z.enum(['sin_verificar', 'activo', 'perdido', 'roto', 'redirigido', 'no_verificable']).optional(),
      unlockStatus: z.boolean().optional(),
      anchor:       z.string().optional(),
      linkType:     z.enum(['follow', 'nofollow', 'sponsored', 'ugc', 'unknown']).optional(),
      placement:    z.enum(['editorial', 'directorio', 'guest_post', 'foro', 'prensa', 'perfil', 'otro']).optional(),
      targetUrl:    z.string().optional(),
      domainRating: z.number().optional(),
      traffic:      z.number().int().optional(),
      language:     z.string().optional(),
      firstSeenAt:  z.string().optional().describe('YYYY-MM-DD, o "" para borrarla'),
      verifiable:   z.boolean().optional(),
      notes:        z.string().optional(),
    },
    request: ({ projectId, backlinkId, ...body }) => ({ method: 'PATCH', path: `/marketing/projects/${projectId}/backlinks/${backlinkId}`, body }),
  },
  {
    name: 'marketing_backlink_delete',
    description: 'Borra un enlace entrante y su historial de chequeos. Para un enlace que se cayó NO uses esto: dejalo en "perdido", que es lo que alimenta el aviso y el informe. Borrar es para una fila cargada por error.',
    inputSchema: { ...projectIdParam, backlinkId: z.number().int() },
    request: ({ projectId, backlinkId }) => ({ method: 'DELETE', path: `/marketing/projects/${projectId}/backlinks/${backlinkId}` }),
  },
  {
    name: 'marketing_backlinks_import',
    description: 'Importa un CSV exportado de Ahrefs, Semrush o del reporte de Enlaces de Search Console. `target: "own"` son enlaces hacia nosotros; `target: "prospects"`, el perfil de un competidor (ahí mandá `competitorDomain`, que es de quién es la evidencia). Es idempotente: re-importar el mismo archivo crea 0 filas. Corré SIEMPRE primero con dryRun:true y mostrale al usuario qué va a entrar y qué se saltea.',
    inputSchema: {
      ...projectIdParam,
      csv:              z.string().describe('Contenido del CSV como texto'),
      format:           z.enum(['auto', 'ahrefs', 'semrush', 'gsc']).optional().describe('Default auto: se detecta por los encabezados'),
      target:           z.enum(['own', 'prospects']).optional().describe('Default own'),
      competitorDomain: z.string().optional().describe('Sólo con target prospects: de qué competidor es este export'),
      dryRun:           z.boolean().optional().describe('true = devuelve qué se importaría sin escribir nada'),
    },
    request: ({ projectId, ...body }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/backlinks/import`, body }),
  },
  {
    name: 'marketing_backlinks_verify_run',
    description: 'Dispara la verificación de los enlaces cargados: va a cada página y chequea si el <a href> sigue puesto, con qué anchor y qué rel. Async: devuelve un jobId, consultalo con marketing_backlinks_job_get. HACE TRÁFICO A SITIOS DE TERCEROS con nuestro nombre, así que hay un cooldown de 6 h por proyecto (429 con los minutos que faltan) y un cron ya lo corre todos los lunes. No lo uses para "refrescar por si acaso". Un chequeo fallido NO da el enlace por perdido: hacen falta dos seguidos.',
    inputSchema: { ...projectIdParam, force: z.boolean().optional().describe('Saltea el cooldown de 6 h. Pedile confirmación al usuario antes de usarlo') },
    request: ({ projectId, force }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/backlinks/verify`, body: { force } }),
  },
  {
    name: 'marketing_backlink_prospect_add',
    description: 'Carga sitios que enlazan a la competencia (acepta un objeto o un array, para cargar 50 de una pasada). La identidad es el DOMINIO, no la URL: la decisión "¿podemos conseguir un enlace de este sitio?" se toma una vez por sitio. `competitorDomain` dice de quién es la evidencia. Si el dominio ya nos enlaza, queda marcado "ya lo tenemos" solo, por el cruce automático contra nuestro inventario.',
    inputSchema: {
      ...projectIdParam,
      domain:             z.string().optional().describe('Host sin www (requerido si no mandás `items`)'),
      competitorDomain:   z.string().optional().describe('A qué competidor enlaza este sitio'),
      linksToCompetitors: z.number().int().optional().describe('Cuántos enlaces le pone a ese competidor: es la señal de prioridad'),
      exampleUrl:         z.string().optional().describe('Una página de muestra donde enlaza al competidor'),
      exampleAnchor:      z.string().optional(),
      domainRating:       z.number().optional(),
      traffic:            z.number().int().optional(),
      language:           z.string().optional(),
      items:              z.array(z.record(z.any())).optional().describe('Varios dominios de una vez'),
    },
    request: ({ projectId, items, competitorDomain, ...one }) => ({
      method: 'POST', path: `/marketing/projects/${projectId}/backlinks/prospects`,
      query:  items?.length ? { competitorDomain } : undefined,
      body:   items?.length ? items : { ...one, competitorDomain },
    }),
  },
  {
    name: 'marketing_backlink_prospect_verdict',
    description: 'Corrige a mano el veredicto de un prospecto y/o lo mueve por el pipeline. Mandar `verdict` SELLA la corrección: la clasificación IA no la vuelve a pisar, ni siquiera durante una corrida ya empezada. `resetVerdict: true` libera el candado y devuelve la fila a la cola de la IA. "Ya lo tenemos" NO se escribe acá: lo pone solo el cruce de dominios contra nuestro inventario.',
    inputSchema: {
      ...projectIdParam,
      prospectId:     z.number().int(),
      verdict:        z.enum(['sin_evaluar', 'conseguible', 'no_conseguible', 'no_vale_la_pena']).optional(),
      resetVerdict:   z.boolean().optional(),
      verdictReason:  z.string().optional(),
      pipelineStatus: z.enum(['sin_empezar', 'contactado', 'negociando', 'conseguido', 'descartado']).optional(),
      pipelineNote:   z.string().optional(),
      ownerId:        z.number().int().optional().describe('Responsable (un miembro del workspace)'),
      cost:           z.number().optional().describe('Si es un guest post o prensa paga'),
      dueDate:        z.string().optional().describe('YYYY-MM-DD'),
      taskId:         z.number().int().optional().describe('Tarea ya creada para esta gestión'),
      domainRating:   z.number().optional(),
      traffic:        z.number().int().optional(),
      language:       z.string().optional(),
      exampleUrl:     z.string().optional(),
    },
    request: ({ projectId, prospectId, ...body }) => ({ method: 'PATCH', path: `/marketing/projects/${projectId}/backlinks/prospects/${prospectId}`, body }),
  },
  {
    name: 'marketing_backlink_prospects_classify',
    description: 'Clasifica con IA los prospectos sin evaluar: decide si es conseguible, no conseguible o no vale la pena, con el motivo de cada uno. CONSUME TOKENS DE IA del workspace — confirmá con el usuario antes de dispararlo. Async: devuelve un jobId. Lo corregido a mano queda afuera siempre. `rerun: true` le pide rehacer SU PROPIA opinión anterior.',
    inputSchema: { ...projectIdParam, rerun: z.boolean().optional() },
    request: ({ projectId, rerun }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/backlinks/prospects/classify`, body: { rerun } }),
  },
  {
    name: 'marketing_backlink_prospect_promote',
    description: 'Cierra una oportunidad: nace el enlace en "Nuestros enlaces" y el prospecto queda "conseguido". `sourceUrl` es la URL de la página que AHORA nos enlaza — NO uses el `exampleUrl` del prospecto, que es donde ese sitio enlaza al COMPETIDOR (registrarías un enlace que no existe). Sin `sourceUrl` el enlace nace no verificable y el verificador no lo puede chequear.',
    inputSchema: {
      ...projectIdParam,
      prospectId: z.number().int(),
      sourceUrl:  z.string().optional().describe('La página que ahora nos enlaza'),
      anchor:     z.string().optional(),
      linkType:   z.enum(['follow', 'nofollow', 'sponsored', 'ugc', 'unknown']).optional(),
      placement:  z.enum(['editorial', 'directorio', 'guest_post', 'foro', 'prensa', 'perfil', 'otro']).optional(),
      notes:      z.string().optional(),
    },
    request: ({ projectId, prospectId, ...body }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/backlinks/prospects/${prospectId}/promote`, body }),
  },
  {
    name: 'marketing_backlink_prospect_delete',
    description: 'Borra un prospecto. Para uno que no sirve preferí marcarlo "no_vale_la_pena" o descartarlo en el pipeline: borrarlo hace que vuelva a aparecer en la próxima importación del mismo competidor y que alguien lo evalúe de nuevo.',
    inputSchema: { ...projectIdParam, prospectId: z.number().int() },
    request: ({ projectId, prospectId }) => ({ method: 'DELETE', path: `/marketing/projects/${projectId}/backlinks/prospects/${prospectId}` }),
  },
  {
    name: 'marketing_backlink_profile_reading_add',
    description: 'Registra lo que reporta una herramienta externa (Ahrefs, Semrush, Search Console) sobre el perfil de enlaces del sitio. Es el único dato que no podemos recomputar, y la brecha contra nuestro inventario dice cuánto falta cargar. Los conteos propios se congelan solos: no los mandes.',
    inputSchema: {
      ...projectIdParam,
      reportedDomains: z.number().int().optional().describe('Dominios de referencia que reporta la herramienta'),
      reportedLinks:   z.number().int().optional().describe('Total de enlaces que reporta'),
      reportedSource:  z.enum(['ahrefs', 'semrush', 'gsc', 'otro']).optional(),
      notes:           z.string().optional(),
    },
    request: ({ projectId, ...body }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/backlinks/profile/readings`, body }),
  },
  {
    name: 'marketing_content_brief_run',
    description: 'Genera un Content Brief con IA para una keyword: headings sugeridos, PAA, entidades y longitud vs el top 10 de Google.',
    inputSchema: { ...projectIdParam, keyword: z.string().describe('Keyword objetivo, máx 120 caracteres') },
    request: ({ projectId, keyword }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/content-briefs`, body: { keyword } }),
  },
  {
    name: 'marketing_content_briefs_list',
    description: 'Lista los Content Briefs ya generados de un proyecto.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/content-briefs` }),
  },
  {
    name: 'marketing_content_brief_get',
    description: 'Detalle de un Content Brief.',
    inputSchema: { ...projectIdParam, briefId: z.number().int() },
    request: ({ projectId, briefId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/content-briefs/${briefId}` }),
  },
  {
    name: 'marketing_content_brief_delete',
    description: 'Elimina un Content Brief.',
    inputSchema: { ...projectIdParam, briefId: z.number().int() },
    request: ({ projectId, briefId }) => ({ method: 'DELETE', path: `/marketing/projects/${projectId}/content-briefs/${briefId}` }),
  },
  {
    name: 'marketing_onpage_audit_run',
    description: 'Dispara una auditoría On-Page (crawler de hasta 15 páginas del sitio: title/meta/H1/alt/canonical/enlaces rotos + sugerencias de enlazado interno). Async: devuelve un auditId. Requiere websiteUrl configurado en el proyecto.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/onpage/audit` }),
  },
  {
    name: 'marketing_onpage_audits_list',
    description: 'Lista las auditorías On-Page ya corridas de un proyecto.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/onpage/audits` }),
  },
  {
    name: 'marketing_onpage_audit_get',
    description: 'Estado/detalle de una auditoría On-Page (score, findings por página, sugerencias de enlazado interno). Útil para hacer polling mientras status=running.',
    inputSchema: { ...projectIdParam, auditId: z.number().int() },
    request: ({ projectId, auditId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/onpage/audits/${auditId}` }),
  },
  {
    name: 'marketing_onpage_audit_delete',
    description: 'Elimina una auditoría On-Page.',
    inputSchema: { ...projectIdParam, auditId: z.number().int() },
    request: ({ projectId, auditId }) => ({ method: 'DELETE', path: `/marketing/projects/${projectId}/onpage/audits/${auditId}` }),
  },
  {
    name: 'marketing_content_gap_run',
    description: 'Dispara un análisis de Content Gap: compara la estructura propia vs el top 4 del SERP de una keyword y detecta temas/secciones que faltan. Async: devuelve un gapId. Requiere SERP_API_KEY configurado y que la keyword ya rankee.',
    inputSchema: { ...projectIdParam, keyword: z.string().describe('Keyword objetivo, máx 120 caracteres') },
    request: ({ projectId, keyword }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/content-gap`, body: { keyword } }),
  },
  {
    name: 'marketing_content_gaps_list',
    description: 'Lista los análisis de Content Gap ya generados de un proyecto.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/content-gaps` }),
  },
  {
    name: 'marketing_content_gap_get',
    description: 'Detalle de un análisis de Content Gap (gaps por prioridad, headings sugeridos).',
    inputSchema: { ...projectIdParam, gapId: z.number().int() },
    request: ({ projectId, gapId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/content-gaps/${gapId}` }),
  },
  {
    name: 'marketing_content_gap_delete',
    description: 'Elimina un análisis de Content Gap.',
    inputSchema: { ...projectIdParam, gapId: z.number().int() },
    request: ({ projectId, gapId }) => ({ method: 'DELETE', path: `/marketing/projects/${projectId}/content-gaps/${gapId}` }),
  },

  // ── PageSpeed Insights ───────────────────────────────────────────────────
  {
    name: 'marketing_pagespeed_urls',
    description: 'Las páginas del proyecto que se pueden medir con PageSpeed: el home más las páginas prioritarias declaradas en el brief de SEO/SEM (`urls_prioritarias`). Usá esto para saber qué pasarle a `url` en marketing_pagespeed_run — el score del home no dice nada de la landing que convierte.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/pagespeed/urls` }),
  },
  {
    name: 'marketing_pagespeed_run',
    description: 'Dispara un análisis de PageSpeed Insights (Core Web Vitals) de una página del proyecto. Consume cuota real de la API de Google — no lo repitas sin necesidad. Async: devuelve un resultId para consultar con marketing_pagespeed_get. Requiere websiteUrl configurado. Sin `url` mide el home; con `url` mide esa página, que tiene que ser una de las que lista marketing_pagespeed_urls (no se aceptan dominios ajenos).',
    inputSchema: {
      ...projectIdParam,
      strategy: z.enum(['mobile', 'desktop']).optional().describe('Default mobile'),
      url: z.string().optional().describe('Página a medir, tal como la devuelve marketing_pagespeed_urls. Omitir = el home'),
    },
    request: ({ projectId, strategy, url }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/pagespeed`, body: { strategy, url } }),
  },
  {
    name: 'marketing_pagespeed_list',
    description: 'Lista los análisis de PageSpeed ya corridos y terminados (sin el detalle completo de métricas — para eso usar marketing_pagespeed_get). Con `url` devuelve solo el historial de esa página.',
    inputSchema: { ...projectIdParam, strategy: z.enum(['mobile', 'desktop']).optional(), url: z.string().optional().describe('Filtra el historial por página'), limit: z.number().int().optional().describe('Default 10, tope 20') },
    request: ({ projectId, strategy, url, limit }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/pagespeed`, query: { strategy, url, limit } }),
  },
  {
    name: 'marketing_pagespeed_get',
    description: 'Detalle completo de un resultado de PageSpeed. Útil para hacer polling mientras status=running. Además del score, cada oportunidad y cada diagnóstico trae `items`: QUÉ arreglar — el recurso, el elemento del DOM o el tercero culpable, con su peso y los ms que cuesta (ej. el audit `largest-contentful-paint-element` dice cuál es el elemento LCP). Y `metrics.field` / `metrics.fieldOrigin` son los datos de USUARIOS REALES de los últimos 28 días (CrUX, con INP): un score de laboratorio con buenos datos de campo no pide lo mismo que uno con malos. Si `metrics.field` es null, esa URL no tiene tráfico suficiente y hay que mirar `fieldOrigin` (todo el sitio).',
    inputSchema: { ...projectIdParam, resultId: z.number().int() },
    request: ({ projectId, resultId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/pagespeed/${resultId}` }),
  },

  // ── GEO Visibility: monitoreo de menciones de marca en IA ─────────────────
  // Catálogo de preguntas + competidores a buscar, y runs que las corren contra
  // un modelo de IA con web search (más caro que el resto de GEO).
  {
    name: 'marketing_visibility_prompts_list',
    description: 'Lista las preguntas configuradas para chequear visibilidad de marca en IA (GEO Visibility) de un proyecto.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/visibility/prompts` }),
  },
  {
    name: 'marketing_visibility_prompt_add',
    description: 'Agrega una pregunta a chequear en GEO Visibility (máx 5 preguntas activas por proyecto).',
    inputSchema: { ...projectIdParam, query: z.string().describe('La pregunta, máx 300 caracteres') },
    request: ({ projectId, query }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/visibility/prompts`, body: { query } }),
  },
  {
    name: 'marketing_visibility_prompt_update',
    description: 'Edita el texto o activa/desactiva una pregunta de GEO Visibility. Reactivarla vuelve a chequear el tope de 5 preguntas activas.',
    inputSchema: {
      ...projectIdParam,
      promptId: z.number().int(),
      query: z.string().optional(),
      active: z.boolean().optional(),
    },
    request: ({ projectId, promptId, query, active }) => ({
      method: 'PATCH',
      path: `/marketing/projects/${projectId}/visibility/prompts/${promptId}`,
      body: { query, active },
    }),
  },
  {
    name: 'marketing_visibility_prompt_delete',
    description: 'Elimina una pregunta de GEO Visibility.',
    inputSchema: { ...projectIdParam, promptId: z.number().int() },
    request: ({ projectId, promptId }) => ({ method: 'DELETE', path: `/marketing/projects/${projectId}/visibility/prompts/${promptId}` }),
  },
  {
    name: 'marketing_visibility_competitors_list',
    description: 'Lista los competidores a detectar en las respuestas de IA (GEO Visibility) de un proyecto.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/visibility/competitors` }),
  },
  {
    name: 'marketing_visibility_competitor_add',
    description: 'Agrega un competidor a detectar en GEO Visibility (máx 4 por proyecto).',
    inputSchema: { ...projectIdParam, name: z.string().describe('Nombre, máx 120 caracteres'), domain: z.string().optional() },
    request: ({ projectId, name, domain }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/visibility/competitors`, body: { name, domain } }),
  },
  {
    name: 'marketing_visibility_competitor_delete',
    description: 'Elimina un competidor de GEO Visibility.',
    inputSchema: { ...projectIdParam, competitorId: z.number().int() },
    request: ({ projectId, competitorId }) => ({ method: 'DELETE', path: `/marketing/projects/${projectId}/visibility/competitors/${competitorId}` }),
  },
  {
    name: 'marketing_visibility_run',
    description: 'Corre un chequeo de GEO Visibility: le hace cada pregunta activa a un modelo de IA con web search y detecta si menciona la marca y a los competidores configurados. Más caro que el resto de GEO (usa búsqueda web) — confirmá antes de correrlo. Requiere al menos 1 pregunta activa. Async: devuelve un runId para consultar con marketing_visibility_run_get.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/visibility/runs` }),
  },
  {
    name: 'marketing_visibility_runs_list',
    description: 'Lista los runs de GEO Visibility ya corridos de un proyecto.',
    inputSchema: { ...projectIdParam, limit: z.number().int().optional().describe('Default 10, tope 50') },
    request: ({ projectId, limit }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/visibility/runs`, query: { limit } }),
  },
  {
    name: 'marketing_visibility_run_get',
    description: 'Detalle de un run de GEO Visibility: resultado por pregunta, si mencionó la marca, qué competidores mencionó y fuentes citadas. Útil para hacer polling mientras status=pending.',
    inputSchema: { ...projectIdParam, runId: z.number().int() },
    request: ({ projectId, runId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/visibility/runs/${runId}` }),
  },
  {
    name: 'marketing_visibility_run_delete',
    description: 'Elimina un run de GEO Visibility.',
    inputSchema: { ...projectIdParam, runId: z.number().int() },
    request: ({ projectId, runId }) => ({ method: 'DELETE', path: `/marketing/projects/${projectId}/visibility/runs/${runId}` }),
  },

  // ── Marketing: escritura ─────────────────────────────────────────────────
  {
    name: 'marketing_geo_audit_run',
    description: 'Dispara una nueva auditoría GEO (visibilidad en IA) para un proyecto. Async: devuelve un auditId para consultar con marketing_geo_audit_get. Requiere que el proyecto tenga websiteUrl configurado.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'POST', path: '/marketing/geo/audit', body: { projectId } }),
  },
  {
    name: 'marketing_add_keyword',
    description: 'Agrega una keyword a trackear en un proyecto.',
    inputSchema: { ...projectIdParam, query: z.string().describe('La keyword/frase a trackear') },
    request: ({ projectId, query }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/keywords`, body: { query } }),
  },
  {
    name: 'marketing_add_competitor',
    description: 'Agrega una cuenta de la competencia para trackear por scraping (Instagram, LinkedIn o Facebook).',
    inputSchema: {
      ...projectIdParam,
      urlOrUsername: z.string().describe('URL o @handle/slug de la cuenta del competidor'),
      platform: z.enum(['instagram', 'linkedin', 'facebook']).optional().describe('Default instagram'),
    },
    request: ({ projectId, urlOrUsername, platform }) => ({
      method: 'POST',
      path: `/marketing/projects/${projectId}/competitors`,
      body: { url: urlOrUsername, platform },
    }),
  },
  {
    name: 'marketing_report_regenerate',
    description: 'Genera o regenera el informe mensual de un proyecto (dispara análisis IA, consume presupuesto de tokens del workspace). Las secciones no incluidas en enabledSections quedan excluidas del informe.',
    inputSchema: {
      ...projectIdParam,
      month: z.string().describe('YYYY-MM, ancla del informe'),
      enabledSections: z.array(z.string()).describe('Claves de sección a incluir, ej. ["analytics","instagram","objectives"]'),
    },
    request: ({ projectId, month, enabledSections }) => ({
      method: 'POST',
      path: `/marketing/projects/${projectId}/reports/${month}/regenerate`,
      body: { enabledSections },
    }),
  },
  {
    name: 'marketing_refresh_run',
    description: 'Dispara un refresco masivo de fuentes de Marketing (GA4, Search Console, Domain Rating, Keywords, Instagram/Facebook/LinkedIn/TikTok/YouTube, Google Ads, Meta Ads, ChatGPT Ads, PageSpeed) — vuelve a traer los datos de cada fuente, lo que automáticamente deja al día el progreso de los objetivos de marketing y el health score (ninguno de los dos se cachea: se recalculan solos en cada lectura, no hace falta nada más). Async: devuelve un jobId al instante, consultar con marketing_refresh_status. Sigue con las demás fuentes/proyectos si una falla.',
    inputSchema: {
      projectId: z.number().int().optional().describe('Proyecto puntual. Sin esto, actualiza todos los proyectos activos del workspace.'),
      sources: z.array(z.enum([
        'analytics', 'search_console', 'domain_rating', 'keywords',
        'instagram', 'facebook', 'linkedin', 'tiktok', 'youtube',
        'google_ads', 'meta_ads', 'chatgpt_ads', 'pagespeed',
      ])).optional().describe('Sin esto, usa las fuentes que cada proyecto tenga conectadas (excepto pagespeed, que consume cuota de la API de Google y solo corre si se pide explícito).'),
    },
    request: ({ projectId, sources }) => ({ method: 'POST', path: '/marketing/refresh', body: { projectId, sources } }),
  },
  {
    name: 'marketing_refresh_status',
    description: 'Estado de un refresco masivo disparado con marketing_refresh_run: running o completed, resumen de conteos (ok/error/sin conexión/en cooldown) y el detalle por proyecto × fuente (incluye el motivo si una fuente falló, ej. token vencido o cooldown activo).',
    inputSchema: { jobId: z.number().int() },
    request: ({ jobId }) => ({ method: 'GET', path: `/marketing/refresh/${jobId}` }),
  },

  // ── Tareas (resto del sistema) ───────────────────────────────────────────
  {
    name: 'tasks_today',
    shape: 'taskLists',
    description: 'La jornada de hoy: tareas pendientes/en curso/bloqueadas/completadas de hoy. Sin userId, la del usuario conectado. Con userId de otra persona, vista de SOLO LECTURA (requiere admin/owner) — no crea ni reabre la jornada de esa persona, ni materializa tareas futuras/recurrentes como sí hace para el dueño.',
    inputSchema: { userId: z.number().int().optional().describe('Ver la jornada de otra persona (admin/owner). Sin esto, la propia.') },
    request: ({ userId }) => ({ method: 'GET', path: '/workdays/today', query: { userId } }),
  },
  {
    name: 'tasks_search',
    description: 'Busca tareas por texto y filtros, con filas livianas. Usala ANTES de crear una tarea para no duplicar lo que ya existe. **Cómo combina las palabras**: `q` se parte en palabras y TODAS tienen que aparecer en el título, en cualquier orden y con cualquier cosa en el medio ("redactar posteos" encuentra "Redactar 3 posteos de noviembre"), y no distingue mayúsculas ni tildes ("aprobacion" encuentra "aprobación"). Buscá 2 o 3 palabras clave, no la frase entera: cada palabra de más es un filtro de más. Por default busca en las tareas de la persona para la que trabajás — las suyas y las de sus agentes —, cualquier estado, las más nuevas primero. Para ver las de otra persona hace falta que tu dueño sea admin/owner.',
    inputSchema: {
      q: z.string().optional().describe('Palabras del título. Todas tienen que aparecer, en cualquier orden; no distingue mayúsculas ni tildes. Sin esto, devuelve las últimas según los demás filtros.'),
      projectId: z.number().int().optional().describe('Acotar a un proyecto (ver list_projects)'),
      status: z.string().optional().describe('Estados separados por coma: PENDING, IN_PROGRESS, PAUSED, BLOCKED, COMPLETED. "open" = todas las abiertas.'),
      executor: z.enum(['user', 'agent', 'any']).optional().describe('Quién la hace: "user" = la persona, "agent" = sus agentes, "any" (default) = las dos'),
      userId: z.number().int().optional().describe('Tareas de otra persona (requiere admin/owner). Sin esto, las de tu dueño.'),
      from: z.string().optional().describe('YYYY-MM-DD — desde qué día de la jornada'),
      to: z.string().optional().describe('YYYY-MM-DD — hasta qué día de la jornada'),
      take: z.number().int().optional().describe('Cuántas devolver (default 20, máximo 50)'),
    },
    request: ({ q, projectId, status, executor, userId, from, to, take }) => ({
      method: 'GET', path: '/tasks/search',
      query: { q, projectId, status, executor, userId, from, to, take },
    }),
  },
  {
    name: 'task_create',
    shape: 'task',
    description: 'Crea una tarea nueva en un proyecto, asignada al usuario conectado por defecto. Opcionalmente futura (scheduledFor) o recurrente (recurrence) — mutuamente excluyentes.',
    inputSchema: {
      ...projectIdParam,
      description: z.string().describe('Descripción de la tarea'),
      targetUserId: z.number().int().optional().describe('Asignar a otro miembro del workspace (default: el usuario conectado)'),
      scheduledFor: z.string().optional().describe('YYYY-MM-DD — tarea futura (one-off): no aparece en foco/backlog hasta esa fecha. Una fecha <= hoy se trata como tarea normal.'),
      dueDate: z.string().optional().describe('YYYY-MM-DD — fecha límite REAL (entrega al cliente, publicación, plazo acordado): para cuándo tiene que estar. No la esconde (eso es scheduledFor): la marca en el dashboard y entra al aviso diario de vencimientos. No inventes una si nadie la pidió. No antes de hoy ni antes de scheduledFor; no se combina con recurrence.'),
      recurrence: z.object({
        frequency: z.enum(['daily', 'weekly', 'monthly', 'annual']).describe('daily=diaria, weekly=semanal, monthly=mensual, annual=anual'),
        weekdays: z.array(z.number().int().min(0).max(6)).optional().describe('Solo weekly: días de la semana, 0=domingo..6=sábado'),
        dayOfMonth: z.number().int().min(1).max(31).optional().describe('Solo monthly/annual: día del mes (default: el día de hoy)'),
        month: z.number().int().min(1).max(12).optional().describe('Solo annual: mes (default: el mes actual)'),
        endDate: z.string().optional().describe('YYYY-MM-DD — última fecha en que se genera una ocurrencia. Omitido = nunca termina.'),
      }).optional().describe('Si se manda, crea una serie recurrente en vez de una tarea normal'),
      executor: z.enum(['agent', 'user']).optional().describe('Quién la ejecuta: "agent" = la hacés vos (el agente) — va a tu lista de trabajo y no ocupa el lugar de "1 en curso" de la persona; "user" (default) = la hace la persona. "agent" no se combina con targetUserId.'),
    },
    request: ({ projectId, description, targetUserId, scheduledFor, dueDate, recurrence, executor }) => ({
      method: 'POST',
      path: '/tasks',
      body: { projectId, description, targetUserId, scheduledFor, dueDate, recurrence, executor },
    }),
  },
  {
    name: 'tasks_agent_queue',
    shape: 'tasks',
    description: 'Tu lista de trabajo como agente: tareas de agente abiertas (pendientes/en curso/pausadas/bloqueadas) — las asignadas a vos y las que la persona delegó a "cualquiera de sus agentes". Revisala al empezar a trabajar. Por default trae todo lo que ya está para hacer; `to` con una fecha más adelante agrega lo PROGRAMADO hasta ese día (que la cola normalmente esconde), y `mine` la recorta a lo tuyo si compartís el conector con otros agentes.',
    inputSchema: {
      mine: z.boolean().optional().describe('true = solo las que llevan tu nombre de agente (el que mandás en `agentName`) más las que todavía no tiene nadie. Útil solo si varios agentes comparten este conector; sin `agentName` declarado no filtra nada.'),
      from: z.string().optional().describe('YYYY-MM-DD — desde qué día mirar. Sin esto, todo lo abierto venga del día que venga (incluido lo arrastrado).'),
      to: z.string().optional().describe('YYYY-MM-DD — hasta qué día mirar. Default: hoy. Subilo para ver lo que tenés programado para los próximos días.'),
    },
    request: ({ mine, from, to }) => ({
      method: 'GET', path: '/tasks/agent-queue',
      query: { mine: mine === true ? 'true' : undefined, from, to },
    }),
  },
  {
    name: 'task_working_on',
    shape: 'task',
    description: 'Registrá en un paso en qué estás trabajando AHORA: queda como tarea tuya (de agente) EN CURSO y la persona lo ve en la app. Usala apenas empezás algo. Dos formas: (1) `taskId` de una tarea ya planificada — de tu lista (`tasks_agent_queue`), del Backlog o programada para otro día de la semana: la trae a hoy si hace falta, la toma para vos y la inicia/retoma/desbloquea; también una tarea de la persona que vas a hacer vos (pasa a ser tuya, salvo que ella la tenga en curso). (2) `description` + `projectId` si es algo nuevo: crea la tarea y la inicia. Preferí siempre (1) si la tarea ya existe, para no duplicar lo planificado. Al terminar, `task_complete`.',
    inputSchema: {
      taskId: z.number().int().optional().describe('Tarea ya planificada que vas a hacer ahora'),
      description: z.string().optional().describe('Si es algo nuevo: qué estás haciendo, como acción concreta ("Redactar 3 posteos de noviembre para Pastiza")'),
      projectId: z.number().int().optional().describe('Si es algo nuevo: proyecto (ver list_projects)'),
    },
    run: async ({ taskId, description, projectId }, call) => {
      if (taskId != null) {
        const prep = await call('PATCH', `/tasks/${taskId}/working-on`)
        if (prep.status >= 400 || prep.data.next === 'none') return prep
        const res = await call('PATCH', `/tasks/${taskId}/${prep.data.next}`)
        if (res.status >= 400) return res
        return { status: res.status, data: { ...res.data, broughtToToday: prep.data.broughtToToday, tookOverFromPerson: prep.data.tookOverFromPerson } }
      }
      if (!description?.trim() || projectId == null) {
        return { status: 400, data: { error: 'Pasá `taskId` (tarea ya planificada) o `description` + `projectId` (algo nuevo)' } }
      }
      const created = await call('POST', '/tasks', { body: { description, projectId, executor: 'agent' } })
      if (created.status >= 400) return created
      return call('PATCH', `/tasks/${created.data.id}/start`)
    },
  },
  {
    name: 'task_log_done',
    shape: 'task',
    description: 'Registrá en UN paso algo que ya hiciste: queda como tarea tuya (de agente) completada, con los minutos que te llevó y, si hace falta, con la fecha del día en que lo hiciste. Reemplaza la secuencia crear/tomar → iniciar → completar → cargar duración. Dos formas: (1) `taskId` de una tarea que ya existe (de tu lista, del Backlog o programada para otro día): la toma y la cierra; (2) `description` + `projectId` si no estaba anotada. Tu tiempo cuenta como horas del proyecto frente al cliente: cargá minutos REALES de trabajo, no estimaciones infladas. Si todavía estás trabajando, usá `task_working_on` en vez de esto.',
    inputSchema: {
      minutes: z.number().int().min(0).max(1440).describe('Minutos reales que te llevó (máximo 1440 = 24h)'),
      taskId: z.number().int().optional().describe('La tarea que ya existe (preferilo siempre que esté anotada, para no duplicar)'),
      description: z.string().optional().describe('Si no estaba anotada: qué hiciste, como acción concreta ("Redactar 3 posteos de noviembre para Pastiza")'),
      projectId: z.number().int().optional().describe('Si no estaba anotada: proyecto (ver list_projects)'),
      date: z.string().optional().describe('YYYY-MM-DD — el día en que lo hiciste, si no fue hoy. Solo dentro del mes en curso: un mes cerrado ya se le informó al cliente.'),
    },
    // Compuesta (ver task_working_on): encadena los endpoints de siempre en vez de
    // tener los suyos, así hereda los efectos de completar una tarea (to-dos
    // vinculados, piezas de Contenido, próximas acciones de Ventas, avisos) sin
    // duplicar nada. El único paso propio es el último, que corrige la fecha.
    run: async ({ taskId, description, projectId, minutes, date }, call) => {
      let id = taskId
      if (id != null) {
        const prep = await call('PATCH', `/tasks/${id}/working-on`)
        if (prep.status >= 400) return prep
        if (prep.data.next !== 'none') {
          const step = await call('PATCH', `/tasks/${id}/${prep.data.next}`)
          if (step.status >= 400) return step
        }
      } else {
        if (!description?.trim() || projectId == null) {
          return { status: 400, data: { error: 'Pasá `taskId` (una tarea que ya existe) o `description` + `projectId` (algo que no estaba anotado)' } }
        }
        const created = await call('POST', '/tasks', { body: { description, projectId, executor: 'agent' } })
        if (created.status >= 400) return created
        id = created.data.id
        const started = await call('PATCH', `/tasks/${id}/start`)
        if (started.status >= 400) return started
      }

      // Desde acá la tarea YA está en curso: si algo falla, se devuelve el error con
      // el taskId y qué quedó a medias, para que el agente lo pueda arreglar en vez
      // de volver a cargar todo y duplicar.
      const partial = (res, warning) => ({ status: res.status, data: { taskId: id, warning, detail: res.data } })

      const done = await call('PATCH', `/tasks/${id}/complete`)
      if (done.status >= 400) return partial(done, `La tarea ${id} quedó EN CURSO: completala con task_complete.`)

      let result = done
      if (minutes != null) {
        const dur = await call('PATCH', `/tasks/${id}/duration`, { body: { minutes } })
        if (dur.status >= 400) return partial(dur, `La tarea ${id} quedó completada pero sin la duración: cargala con task_set_duration.`)
        result = dur
      }

      if (date) {
        const moved = await call('PATCH', `/tasks/${id}/logged-at`, { body: { date } })
        if (moved.status >= 400) return partial(moved, `La tarea ${id} quedó completada con su duración, pero registrada HOY y no el ${date}.`)
        return { status: 200, data: { ...moved.data.task, loggedOn: moved.data.date, workedMinutes: moved.data.workedMinutes } }
      }
      return result
    },
  },
  {
    name: 'tasks_agent_updates',
    description: 'Tus novedades — revisala al empezar a trabajar: no recibís avisos, así que es la única forma de enterarte de lo que pasó mientras no estabas. Cada una trae `kind`, el estado actual de la tarea y sus últimos comentarios. `completed` = una tarea que VOS creaste la completó alguien (quién, cuándo, cuánto llevó; muchas veces el resultado está en los comentarios) — si declarás tu agentName, solo las que creaste con ese nombre. `unblocked` = la persona destrabó una tarea tuya que estaba bloqueada: quedó PAUSADA, leé el comentario (ahí está la respuesta a lo que preguntaste) y retomala con `task_resume`. `comment` = te comentó algo en una tarea tuya (una indicación, una aprobación): leelo antes de seguir. Cada novedad aparece una sola vez: se marca como vista al devolverla (markSeen: false para solo mirar).',
    inputSchema: {
      markSeen: z.boolean().optional().describe('false = solo leer, sin marcarlas como vistas (default true)'),
    },
    request: ({ markSeen }) => ({ method: 'GET', path: '/tasks/agent-updates', query: { markSeen: markSeen === false ? 'false' : undefined } }),
  },
  {
    name: 'task_set_executor',
    shape: 'task',
    description: 'Cambia quién ejecuta una tarea propia que NO esté en curso ni completada: "agent" = te la tomás vos (pasa a tu lista de trabajo), "user" = se la devolvés a la persona. scope "series" en una tarea recurrente aplica a toda la serie.',
    inputSchema: {
      taskId: z.number().int(),
      executor: z.enum(['agent', 'user']),
      scope: z.enum(['this', 'series']).optional().describe('Solo tareas recurrentes: "series" = esta y toda la serie'),
    },
    request: ({ taskId, executor, scope }) => ({
      method: 'PATCH', path: `/tasks/${taskId}/agent`,
      query: { scope: scope === 'series' ? 'series' : undefined },
      body: { executor },
    }),
  },
  {
    name: 'task_update',
    shape: 'task',
    description: 'Corrige una tarea de la persona para la que trabajás (incluidas tus tareas de agente): el texto (la descripción ES el título de la tarea, no hay campos separados), el proyecto, la fecha de una tarea futura o la fecha límite (dueDate). Las @menciones nuevas en el texto avisan a quien se menciona. scope "series" en una tarea recurrente aplica texto y proyecto a toda la serie abierta. En una tarea completada solo se puede corregir el texto.',
    inputSchema: {
      taskId: z.number().int(),
      description: z.string().optional().describe('Texto nuevo de la tarea (reemplaza al anterior)'),
      projectId: z.number().int().optional().describe('Moverla a otro proyecto'),
      scheduledFor: z.string().optional().describe('YYYY-MM-DD — solo tareas futuras one-off: nueva fecha de aparición (posterior a hoy)'),
      dueDate: z.string().nullable().optional().describe('YYYY-MM-DD — nueva fecha límite (no antes de hoy); null la quita. Si la tarea la delegó otra persona, se le avisa del cambio. No se cambia en una tarea completada.'),
      scope: z.enum(['this', 'series']).optional().describe('Solo tareas recurrentes: "series" = esta y toda la serie'),
    },
    request: ({ taskId, description, projectId, scheduledFor, dueDate, scope }) => ({
      method: 'PATCH', path: `/tasks/${taskId}`,
      query: { scope: scope === 'series' ? 'series' : undefined },
      body: { description, projectId, scheduledFor, dueDate },
    }),
  },
  {
    name: 'task_reassign',
    shape: 'task',
    description: 'Pasa una tarea de la persona para la que trabajás a otro miembro activo del workspace (ids con team_list); le llega un aviso. Si era una tarea de agente, pasa a ser una tarea común de esa persona (no se puede mientras esté en curso). No sirve para tareas completadas.',
    inputSchema: {
      taskId: z.number().int(),
      targetUserId: z.number().int().describe('Nuevo responsable'),
    },
    request: ({ taskId, targetUserId }) => ({ method: 'PATCH', path: `/tasks/${taskId}`, body: { targetUserId } }),
  },
  {
    name: 'task_comments_list',
    description: 'Comentarios de una tarea, del más viejo al más nuevo. Los que dejó un agente traen `agent` ({id,label}).',
    inputSchema: { taskId: z.number().int() },
    request: ({ taskId }) => ({ method: 'GET', path: `/tasks/${taskId}/comments` }),
  },
  {
    name: 'task_comment',
    description: 'Deja un comentario en una tarea (avances, notas, resultados) sin bloquearla. Queda firmado por vos como agente de la persona; le avisa a ella, al responsable de la tarea, a quienes comentaron antes y a los seguidores. @Nombre menciona a alguien del workspace.',
    inputSchema: {
      taskId: z.number().int(),
      text: z.string().describe('Texto plano; los links se muestran clickeables'),
    },
    request: ({ taskId, text }) => ({ method: 'POST', path: `/tasks/${taskId}/comments`, body: { text } }),
  },
  {
    name: 'task_attachments_list',
    description: 'Archivos adjuntos de una tarea (viven en la Nube del proyecto, carpeta "Tareas / <Mes> / <tarea>").',
    inputSchema: { taskId: z.number().int() },
    request: ({ taskId }) => ({ method: 'GET', path: `/tasks/${taskId}/attachments` }),
  },
  {
    name: 'task_attach_file',
    description: 'Adjunta un archivo a una tarea; se guarda en la Nube del proyecto. Mandá exactamente UNA fuente: `content` (texto: informes, borradores, markdown, CSV, JSON — lo más común), `contentBase64` (binario chico: el request entero no puede pasar de ~1MB) o `url` (archivo público descargable, ej. una imagen ya generada; hasta 25MB). No se aceptan HTML ni SVG.',
    inputSchema: {
      taskId: z.number().int(),
      name: z.string().describe('Nombre del archivo con extensión, ej. "informe-octubre.md". La extensión define el tipo si no se puede detectar.'),
      content: z.string().optional().describe('Contenido de texto del archivo'),
      contentBase64: z.string().optional().describe('Contenido binario en base64'),
      url: z.string().optional().describe('URL pública http(s) del archivo a descargar'),
      mimeType: z.string().optional().describe('Opcional: tipo MIME, si la extensión no alcanza'),
    },
    request: ({ taskId, ...body }) => ({ method: 'POST', path: `/tasks/${taskId}/attachments/direct`, body }),
  },
  {
    name: 'task_checklist_list',
    description: 'Subtareas de una tarea (su checklist): los pasos en que está partida, con `done` y el orden. Las tools que devuelven la tarea ya la traen en `checklist` — usá esta solo si la tenés sin ese campo (ej. después de `tasks_search`).',
    inputSchema: { taskId: z.number().int() },
    request: ({ taskId }) => ({ method: 'GET', path: `/tasks/${taskId}/checklist` }),
  },
  {
    name: 'task_checklist_set',
    description: 'Tilda (o destilda) una subtarea: `itemId` sale del `checklist` de la tarea. Tildá cada paso APENAS lo terminás, no todos juntos al final: así la persona ve el progreso ("2 de 4") en vivo en su dashboard mientras trabajás, en vez de enterarse solo cuando cerrás la tarea. Devuelve el checklist completo actualizado. Tildar el último paso NO completa la tarea: cerrala vos con `task_complete`.',
    inputSchema: {
      taskId: z.number().int(),
      itemId: z.number().int().describe('Id de la subtarea, del `checklist` de la tarea'),
      done: z.boolean().optional().describe('true (default) = hecha; false = destildar algo que habías marcado por error'),
    },
    request: ({ taskId, itemId, done }) => ({
      method: 'PATCH', path: `/tasks/${taskId}/checklist/${itemId}`, body: { done: done !== false },
    }),
  },
  {
    name: 'task_checklist_add',
    description: 'Agrega subtareas a una tarea: un `text` de varias líneas entra como varias (una por línea). Sirve para dejar anotados los pasos que descubrís al arrancar algo grande, de forma que la persona vea en qué está partido el trabajo. Hasta 20 por tarea: si no alcanzan, la tarea era en realidad varias. Devuelve el checklist completo.',
    inputSchema: {
      taskId: z.number().int(),
      text: z.string().describe('Una subtarea, o varias separadas por saltos de línea'),
    },
    request: ({ taskId, text }) => ({ method: 'POST', path: `/tasks/${taskId}/checklist`, body: { text } }),
  },
  {
    name: 'task_checklist_templates',
    description: 'Lista las plantillas de subtareas de un proyecto: checklists que el equipo guardó para los trabajos que se repiten en esa cuenta (ej. "Nota de blog": redactar, revisar, publicar). Antes de armar a mano el checklist de una tarea, fijate si ya hay una plantilla para ese tipo de trabajo.',
    inputSchema: { projectId: z.number().int() },
    request: ({ projectId }) => ({ method: 'GET', path: `/projects/${projectId}/checklist-templates` }),
  },
  {
    name: 'task_checklist_apply_template',
    description: 'Copia los pasos de una plantilla del proyecto al final del checklist de una tarea, sin tildar. La plantilla tiene que ser del mismo proyecto que la tarea. Si no entran todos (tope de 20 por tarea) no agrega ninguno. Devuelve el checklist completo.',
    inputSchema: { taskId: z.number().int(), templateId: z.number().int() },
    request: ({ taskId, templateId }) => ({ method: 'POST', path: `/tasks/${taskId}/checklist/from-template`, body: { templateId } }),
  },
  {
    name: 'task_delete',
    description: 'Elimina una tarea de agente abierta de tu lista de trabajo (las tuyas o las delegadas a "cualquiera de mis agentes"), o una tarea de tu dueño que creó un agente y en la que todavía no registró tiempo (para unificar duplicadas: pasá antes lo vigente a la tarea que queda). No sirve para tareas que creó una persona, de otras personas, recurrentes de la persona ni ya completadas. scope "series" en una tarea recurrente elimina la serie y sus instancias abiertas (las completadas quedan en el historial).',
    inputSchema: {
      taskId: z.number().int(),
      scope: z.enum(['this', 'series']).optional().describe('Solo tareas recurrentes: "series" = esta y toda la serie'),
    },
    request: ({ taskId, scope }) => ({
      method: 'DELETE', path: `/tasks/${taskId}`,
      query: { scope: scope === 'series' ? 'series' : undefined },
    }),
  },
  {
    name: 'task_start',
    shape: 'task',
    description: 'Inicia una tarea (pasa a IN_PROGRESS). En una tarea humana falla si la persona ya tiene otra en curso; las tareas de agente no tienen ese límite.',
    inputSchema: { taskId: z.number().int() },
    request: ({ taskId }) => ({ method: 'PATCH', path: `/tasks/${taskId}/start` }),
  },
  {
    name: 'task_pause',
    shape: 'task',
    description: 'Pausa una tarea en curso.',
    inputSchema: { taskId: z.number().int() },
    request: ({ taskId }) => ({ method: 'PATCH', path: `/tasks/${taskId}/pause` }),
  },
  {
    name: 'task_resume',
    shape: 'task',
    description: 'Reanuda una tarea pausada.',
    inputSchema: { taskId: z.number().int() },
    request: ({ taskId }) => ({ method: 'PATCH', path: `/tasks/${taskId}/resume` }),
  },
  {
    name: 'task_complete',
    shape: 'task',
    description: 'Marca una tarea como completada. Sirve en curso, pausada o pendiente (no hace falta iniciarla antes; bloqueada no: desbloqueala primero). La tarea sigue siendo de quien era: si la persona te dice que ELLA ya hizo una tarea suya, usá esta tool (no `task_log_done`, que la pasaría a ser tuya). Si la tarea estaba pendiente, pasá `minutes` con lo que llevó — en una tarea tuya son horas que se le informan al cliente: minutos REALES; sin `minutes` queda en 0. Una pausada conserva lo que ya se trabajó.',
    inputSchema: {
      taskId: z.number().int(),
      minutes: z.number().int().min(0).max(1440).optional().describe('Solo si la tarea está pendiente (nunca se inició): minutos reales que llevó, máximo 1440'),
    },
    request: ({ taskId, minutes }) => ({ method: 'PATCH', path: `/tasks/${taskId}/complete`, ...(minutes != null ? { body: { minutes } } : {}) }),
  },
  {
    name: 'task_block',
    shape: 'task',
    description: 'Bloquea una tarea en curso con un motivo. En una tarea tuya (de agente) el aviso le llega solo a la persona dueña, que es quien te destraba: poné en el motivo exactamente qué necesitás saber o qué tiene que aprobarte. Cuando lo haga te queda como novedad en `tasks_agent_updates` (la tarea vuelve PAUSADA, no en curso). En una tarea de una persona notifica al equipo del proyecto.',
    inputSchema: { taskId: z.number().int(), reason: z.string().describe('Motivo del bloqueo') },
    request: ({ taskId, reason }) => ({ method: 'PATCH', path: `/tasks/${taskId}/block`, body: { reason } }),
  },
  {
    name: 'task_unblock',
    shape: 'task',
    description: 'Desbloquea una tarea y la deja en curso: usala cuando VOS resolviste lo que te frenaba. Si la destraba la persona desde la app es distinto — la tarea queda PAUSADA y te llega como novedad en `tasks_agent_updates`, para retomarla con `task_resume`.',
    inputSchema: { taskId: z.number().int() },
    request: ({ taskId }) => ({ method: 'PATCH', path: `/tasks/${taskId}/unblock` }),
  },
  {
    name: 'task_set_duration',
    shape: 'task',
    description: 'Edita el tiempo registrado de una tarea ya completada (en minutos). Solo funciona sobre tareas COMPLETED; sobreescribe el tiempo que cuenta en Reportes/Productividad. Tu tiempo SÍ cuenta como horas del proyecto frente al cliente: registrá minutos reales de trabajo, no estimaciones infladas. Máximo 1440 (24h).',
    inputSchema: { taskId: z.number().int(), minutes: z.number().int().min(0).max(1440).describe('Minutos totales a registrar (máximo 1440 = 24h)') },
    request: ({ taskId, minutes }) => ({ method: 'PATCH', path: `/tasks/${taskId}/duration`, body: { minutes } }),
  },

  // ── Contenido (calendario de piezas de RRSS con aprobación del cliente) ──
  // Catálogo fijo de backend/src/lib/contentCatalog.js.
  {
    name: 'contenido_pieces_list',
    description: 'Lista las piezas de contenido de un proyecto. Sin status, excluye "publicado" (vive aparte). status acepta varios separados por coma.',
    inputSchema: {
      ...projectIdParam,
      status: z.string().optional().describe('Uno o más de: idea,produccion,revision,aprobacion,cambios,aprobado,programado,publicado,archivado (coma-separado)'),
      network: z.enum(['instagram', 'facebook', 'tiktok', 'linkedin', 'youtube', 'x', 'threads', 'pinterest', 'blog', 'email']).optional(),
      ownerId: z.number().int().optional(),
      from: z.string().optional().describe('YYYY-MM-DD'),
      to: z.string().optional().describe('YYYY-MM-DD'),
      q: z.string().optional().describe('búsqueda por texto'),
      skip: z.number().int().optional(),
      take: z.number().int().optional(),
    },
    request: ({ projectId, ...rest }) => ({ method: 'GET', path: `/contenido/projects/${projectId}/pieces`, query: rest }),
  },
  {
    name: 'contenido_piece_get',
    description: 'Detalle de una pieza de contenido (copy, assets, estado, responsable, historial de tareas).',
    inputSchema: { ...projectIdParam, pieceId: z.number().int() },
    request: ({ projectId, pieceId }) => ({ method: 'GET', path: `/contenido/projects/${projectId}/pieces/${pieceId}` }),
  },
  {
    name: 'contenido_piece_history',
    description: 'Timeline de cambios de estado de una pieza (quién hizo qué y cuándo, incluye decisiones del cliente).',
    inputSchema: { ...projectIdParam, pieceId: z.number().int() },
    request: ({ projectId, pieceId }) => ({ method: 'GET', path: `/contenido/projects/${projectId}/pieces/${pieceId}/history` }),
  },
  {
    name: 'contenido_summary',
    description: 'Resumen de Contenido de un proyecto: cantidad de piezas por estado y cuántas esperan aprobación del cliente.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/contenido/projects/${projectId}/summary` }),
  },
  {
    name: 'contenido_piece_comments_list',
    description: 'Lista el hilo de comentarios de una pieza (internos y del cliente mezclados, con su visibility).',
    inputSchema: { ...projectIdParam, pieceId: z.number().int() },
    request: ({ projectId, pieceId }) => ({ method: 'GET', path: `/contenido/projects/${projectId}/pieces/${pieceId}/comments` }),
  },
  {
    name: 'contenido_piece_create',
    description: 'Crea una pieza de contenido nueva (arranca en estado "idea" si no se especifica status).',
    inputSchema: {
      ...projectIdParam,
      title: z.string().describe('Título de la pieza'),
      types: z.array(z.enum(['post', 'carrusel', 'reel', 'story', 'video', 'articulo', 'newsletter', 'otro'])).optional(),
      networks: z.array(z.enum(['instagram', 'facebook', 'tiktok', 'linkedin', 'youtube', 'x', 'threads', 'pinterest', 'blog', 'email'])).optional(),
      status: z.enum(['idea', 'produccion', 'revision', 'aprobacion', 'cambios', 'aprobado', 'programado', 'publicado', 'archivado']).optional(),
      copy: z.string().optional().describe('Texto del posteo — este sí viaja al portal del cliente'),
      hashtags: z.string().optional(),
      designDetails: z.string().optional().describe('Brief de diseño — nunca viaja al portal'),
      internalNotes: z.string().optional().describe('Notas internas — nunca viaja al portal'),
      scheduledAt: z.string().optional().describe('Fecha/hora ISO de publicación'),
      ownerId: z.number().int().optional().describe('Responsable (miembro del workspace)'),
    },
    request: ({ projectId, ...body }) => ({ method: 'POST', path: `/contenido/projects/${projectId}/pieces`, body }),
  },
  {
    name: 'contenido_piece_update',
    description: 'Edita campos de una pieza de contenido, incluido el status (dispara el log de cambio de estado). Solo manda los campos que quieras cambiar.',
    inputSchema: {
      ...projectIdParam,
      pieceId: z.number().int(),
      title: z.string().optional(),
      types: z.array(z.enum(['post', 'carrusel', 'reel', 'story', 'video', 'articulo', 'newsletter', 'otro'])).optional(),
      networks: z.array(z.enum(['instagram', 'facebook', 'tiktok', 'linkedin', 'youtube', 'x', 'threads', 'pinterest', 'blog', 'email'])).optional(),
      status: z.enum(['idea', 'produccion', 'revision', 'aprobacion', 'cambios', 'aprobado', 'programado', 'publicado', 'archivado']).optional(),
      copy: z.string().optional(),
      hashtags: z.string().optional(),
      designDetails: z.string().optional(),
      internalNotes: z.string().optional(),
      scheduledAt: z.string().optional(),
      ownerId: z.number().int().optional(),
    },
    request: ({ projectId, pieceId, ...body }) => ({ method: 'PATCH', path: `/contenido/projects/${projectId}/pieces/${pieceId}`, body }),
  },
  {
    name: 'contenido_piece_delete',
    description: 'Elimina (soft-delete) una pieza de contenido.',
    inputSchema: { ...projectIdParam, pieceId: z.number().int() },
    request: ({ projectId, pieceId }) => ({ method: 'DELETE', path: `/contenido/projects/${projectId}/pieces/${pieceId}` }),
  },
  {
    name: 'contenido_piece_send_to_dashboard',
    description: 'Crea una tarea en el dashboard del responsable ACTUAL de la pieza ("enviar al dashboard"). 409 si el tramo anterior sigue en curso.',
    inputSchema: { ...projectIdParam, pieceId: z.number().int() },
    request: ({ projectId, pieceId }) => ({ method: 'POST', path: `/contenido/projects/${projectId}/pieces/${pieceId}/send-to-dashboard` }),
  },
  {
    name: 'contenido_asset_upload',
    description: 'Sube una imagen o un video a una pieza de contenido (lo que el cliente ve en el portal junto al copy). Mandá UNA fuente: `url` (lo normal — una imagen ya generada, hasta 25MB por esta vía) o `contentBase64` (binario chico: el request entero no puede pasar de ~1MB). Imágenes PNG/JPG/WEBP/GIF, videos MP4/MOV/WEBM; hasta 8 archivos por pieza. El archivo queda además espejado en la Nube del proyecto. Subir un asset NO le avisa nada al cliente: el único aviso por mail lo dispara contenido_request_approval.',
    inputSchema: {
      ...projectIdParam,
      pieceId: z.number().int(),
      name: z.string().describe('Nombre del archivo con extensión, ej. "pastiza-nov-01.jpg"'),
      url: z.string().optional().describe('URL pública http(s) del archivo a descargar'),
      contentBase64: z.string().optional().describe('Contenido binario en base64'),
      mimeType: z.string().optional().describe('Opcional: tipo MIME, si la extensión no alcanza'),
    },
    request: ({ projectId, pieceId, ...body }) => ({
      method: 'POST', path: `/contenido/projects/${projectId}/pieces/${pieceId}/assets/direct`, body,
    }),
  },
  {
    name: 'contenido_request_approval',
    description: 'Manda el email de "pedir aprobación" a los contactos del cliente que pueden aprobar. Sin pieceIds, incluye todas las piezas en estado "aprobacion".',
    inputSchema: { ...projectIdParam, pieceIds: z.array(z.number().int()).optional() },
    request: ({ projectId, pieceIds }) => ({ method: 'POST', path: `/contenido/projects/${projectId}/request-approval`, body: { pieceIds } }),
  },
  {
    name: 'contenido_piece_comment_add',
    description: 'Agrega un comentario a una pieza. visibility "internal" (default, solo equipo) o "client" (lo ve el cliente en el portal y le llega por email; 400 si el proyecto no tiene portal activo con Contenido o contactos).',
    inputSchema: {
      ...projectIdParam,
      pieceId: z.number().int(),
      body: z.string().describe('Texto del comentario'),
      visibility: z.enum(['internal', 'client']).optional().describe('Default internal'),
    },
    request: ({ projectId, pieceId, body, visibility }) => ({
      method: 'POST',
      path: `/contenido/projects/${projectId}/pieces/${pieceId}/comments`,
      body: { body, visibility },
    }),
  },

  // ── Ventas (CRM) ─────────────────────────────────────────────────────────
  // Catálogo fijo de backend/src/lib/salesCatalog.js. Sin projectIdParam: Ventas
  // no cuelga de un proyecto (cuelga de empresa/contacto/lead a nivel workspace).
  {
    name: 'ventas_dashboard',
    description: 'Tarjetas del dashboard de Ventas: total de leads, propuestas del mes, por cerrar, ganados/perdidos del mes, acciones de hoy/vencidas.',
    inputSchema: {},
    request: () => ({ method: 'GET', path: '/ventas/dashboard' }),
  },
  {
    name: 'ventas_metrics',
    description: 'Métricas/forecast de Ventas: forecast ponderado, win rate, ticket y ciclo promedio, embudo por etapa, ranking por responsable, leads por origen.',
    inputSchema: {},
    request: () => ({ method: 'GET', path: '/ventas/metrics' }),
  },
  {
    name: 'ventas_origins_list',
    description: 'Orígenes de lead disponibles en el workspace: el catálogo base y los propios (`custom: true`, key con prefijo "c_"), cada uno con cuántos leads lo usan. Si conseguiste vos el lead y hay un origen propio con tu nombre de agente, usá esa key en `origin` al crearlo.',
    inputSchema: {},
    request: () => ({ method: 'GET', path: '/ventas/origins' }),
  },
  {
    name: 'ventas_team',
    description: 'Lista los responsables comerciales asignables (admins + miembros con acceso al módulo Ventas).',
    inputSchema: {},
    request: () => ({ method: 'GET', path: '/ventas/team' }),
  },
  {
    name: 'ventas_companies_list',
    description: 'Lista empresas del CRM, opcionalmente filtradas por texto.',
    inputSchema: { search: z.string().optional() },
    request: ({ search }) => ({ method: 'GET', path: '/ventas/companies', query: { search } }),
  },
  {
    name: 'ventas_company_get',
    description: 'Detalle de una empresa del CRM.',
    inputSchema: { companyId: z.number().int() },
    request: ({ companyId }) => ({ method: 'GET', path: `/ventas/companies/${companyId}` }),
  },
  {
    name: 'ventas_company_create',
    description: 'Crea una empresa en el CRM.',
    inputSchema: {
      name: z.string().describe('Nombre de la empresa'),
      website: z.string().optional(),
      industry: z.string().optional(),
      notes: z.string().optional(),
    },
    request: (body) => ({ method: 'POST', path: '/ventas/companies', body }),
  },
  {
    name: 'ventas_company_update',
    description: 'Edita una empresa del CRM.',
    inputSchema: {
      companyId: z.number().int(),
      name: z.string().optional(),
      website: z.string().optional(),
      industry: z.string().optional(),
      notes: z.string().optional(),
    },
    request: ({ companyId, ...body }) => ({ method: 'PATCH', path: `/ventas/companies/${companyId}`, body }),
  },
  {
    name: 'ventas_company_delete',
    description: 'Elimina una empresa del CRM (cascada: borra sus contactos y leads).',
    inputSchema: { companyId: z.number().int() },
    request: ({ companyId }) => ({ method: 'DELETE', path: `/ventas/companies/${companyId}` }),
  },
  {
    name: 'ventas_contacts_list',
    description: 'Lista contactos del CRM, opcionalmente de una empresa puntual.',
    inputSchema: { companyId: z.number().int().optional() },
    request: ({ companyId }) => ({ method: 'GET', path: '/ventas/contacts', query: { companyId } }),
  },
  {
    name: 'ventas_contact_create',
    description: 'Crea un contacto dentro de una empresa del CRM.',
    inputSchema: {
      companyId: z.number().int(),
      name: z.string(),
      title: z.string().optional().describe('Cargo'),
      email: z.string().optional(),
      phone: z.string().optional(),
    },
    request: (body) => ({ method: 'POST', path: '/ventas/contacts', body }),
  },
  {
    name: 'ventas_contact_update',
    description: 'Edita un contacto del CRM.',
    inputSchema: {
      contactId: z.number().int(),
      name: z.string().optional(),
      title: z.string().optional(),
      email: z.string().optional(),
      phone: z.string().optional(),
    },
    request: ({ contactId, ...body }) => ({ method: 'PATCH', path: `/ventas/contacts/${contactId}`, body }),
  },
  {
    name: 'ventas_contact_delete',
    description: 'Elimina un contacto del CRM.',
    inputSchema: { contactId: z.number().int() },
    request: ({ contactId }) => ({ method: 'DELETE', path: `/ventas/contacts/${contactId}` }),
  },
  {
    name: 'ventas_leads_list',
    description: 'Lista leads del CRM con filtros. Sin archived, devuelve solo los activos (no archivados).',
    inputSchema: {
      status: LEAD_STATUS_ENUM.optional(),
      ownerId: z.number().int().optional(),
      origin: LEAD_ORIGIN_ENUM.optional(),
      from: z.string().optional().describe('YYYY-MM-DD, por fecha de alta'),
      to: z.string().optional().describe('YYYY-MM-DD, por fecha de alta'),
      search: z.string().optional(),
      archived: z.boolean().optional().describe('true = solo archivados'),
    },
    request: (query) => ({ method: 'GET', path: '/ventas/leads', query }),
  },
  {
    name: 'ventas_lead_get',
    description: 'Detalle completo de un lead: empresa, contactos, timeline, próximas acciones, propuestas e investigaciones. `origin` es el canal por el que llegó (google_ads, meta_ads, organico, redes_sociales, email, directo_desconocido, sitio_web, referido…) y `originDetail`, el detalle de esa atribución: `kind` "meta_referral" (anuncio de Meta: headline, sourceUrl, sourceId, ctwaClid), "click" (link de seguimiento de WhatsApp: utmSource/utmMedium/utmCampaign, gclid/gbraid/wbraid/fbclid, referrer, landingPage, clickedAt) o "form" (formulario web con sus campos ocultos: los mismos campos que "click" + submittedAt).',
    inputSchema: { leadId: z.number().int() },
    request: ({ leadId }) => ({ method: 'GET', path: `/ventas/leads/${leadId}` }),
  },
  {
    name: 'ventas_lead_create',
    description: 'Crea un lead nuevo. Para la empresa/contacto se puede mandar un id existente o datos para crearlos inline (companyId O newCompany, primaryContactId O newContact).',
    inputSchema: {
      companyId: z.number().int().optional(),
      newCompany: z.object({ name: z.string(), website: z.string().optional(), industry: z.string().optional(), notes: z.string().optional() }).optional(),
      primaryContactId: z.number().int().optional(),
      newContact: z.object({ name: z.string(), title: z.string().optional(), email: z.string().optional(), phone: z.string().optional() }).optional(),
      ownerId: z.number().int().optional(),
      status: LEAD_STATUS_ENUM.optional().describe('Default: prospecto'),
      origin: LEAD_ORIGIN_ENUM.optional(),
      estimatedValue: z.number().optional(),
      currency: z.string().optional().describe('Default: ARS'),
      title: z.string().optional().describe('Título/nombre del lead'),
      nextContactAt: z.string().optional().describe('YYYY-MM-DD'),
    },
    request: (body) => ({ method: 'POST', path: '/ventas/leads', body }),
  },
  {
    name: 'ventas_lead_update',
    description: 'Edita los campos generales de un lead (no el estado/responsable, que tienen tools propias).',
    inputSchema: {
      leadId: z.number().int(),
      title: z.string().optional(),
      origin: LEAD_ORIGIN_ENUM.optional(),
      estimatedValue: z.number().optional(),
      currency: z.string().optional(),
      nextContactAt: z.string().optional().describe('YYYY-MM-DD'),
      notes: z.string().optional().describe('Notas de reunión (HTML o texto)'),
      primaryContactId: z.number().int().optional(),
      companyId: z.number().int().optional(),
    },
    request: ({ leadId, ...body }) => ({ method: 'PATCH', path: `/ventas/leads/${leadId}`, body }),
  },
  {
    name: 'ventas_lead_delete',
    description: 'Elimina un lead. Falla si tiene propuestas confirmadas.',
    inputSchema: { leadId: z.number().int() },
    request: ({ leadId }) => ({ method: 'DELETE', path: `/ventas/leads/${leadId}` }),
  },
  {
    name: 'ventas_lead_set_status',
    description: 'Cambia el estado de un lead (mueve la columna del pipeline). lostReason es obligatorio si el estado nuevo es "perdido". Si al pasar a "propuesta" responde OWNER_REQUIRED, el lead no tiene responsable: preguntale a la persona quién lo lleva y reintentá con ownerId.',
    inputSchema: { leadId: z.number().int(), status: LEAD_STATUS_ENUM, lostReason: z.string().optional(), ownerId: z.number().int().optional().describe('Asigna el responsable en el mismo paso') },
    request: ({ leadId, status, lostReason, ownerId }) => ({ method: 'PATCH', path: `/ventas/leads/${leadId}/status`, body: { status, lostReason, ownerId } }),
  },
  {
    name: 'ventas_lead_set_owner',
    description: 'Cambia el responsable comercial de un lead (notifica al nuevo responsable).',
    inputSchema: { leadId: z.number().int(), ownerId: z.number().int().nullable().describe('null para quitar responsable') },
    request: ({ leadId, ownerId }) => ({ method: 'PATCH', path: `/ventas/leads/${leadId}/owner`, body: { ownerId } }),
  },
  {
    name: 'ventas_lead_archive',
    description: 'Archiva o desarchiva un lead (lo saca del Pipeline sin borrarlo). Un lead abierto archivado sigue sumando en el pipeline y el forecast: si la oportunidad se cayó, mandá markLost con el motivo en reason (ej. "Sin respuesta").',
    inputSchema: { leadId: z.number().int(), archived: z.boolean(), reason: z.string().optional(), markLost: z.boolean().optional().describe('Además lo marca Perdido; reason pasa a ser obligatorio') },
    request: ({ leadId, archived, reason, markLost }) => ({ method: 'PATCH', path: `/ventas/leads/${leadId}/archive`, body: { archived, reason, markLost } }),
  },
  {
    name: 'ventas_lead_followup',
    description: 'Seguimiento automático de una propuesta enviada (lead en "propuesta"). replied: true = el cliente respondió, se cortan los seguimientos pendientes; false = retomarlo, contando desde hoy.',
    inputSchema: { leadId: z.number().int(), replied: z.boolean() },
    request: ({ leadId, replied }) => ({ method: 'PATCH', path: `/ventas/leads/${leadId}/followup`, body: { replied } }),
  },
  {
    name: 'ventas_lead_followup_extend',
    description: 'Le da 15 días más a una propuesta antes de que se cierre sola por falta de respuesta. La fecha de cierre está en `proposalClose.date` de `ventas_lead_get`.',
    inputSchema: { leadId: z.number().int() },
    request: ({ leadId }) => ({ method: 'POST', path: `/ventas/leads/${leadId}/followup/extend` }),
  },
  {
    name: 'ventas_lead_convert',
    description: 'Convierte un lead (en estado "propuesta" o "ganado") en un Proyecto real. Lo marca ganado y vincula el proyecto.',
    inputSchema: {
      leadId: z.number().int(),
      name: z.string().optional().describe('Default: nombre de la empresa'),
      serviceIds: z.array(z.number().int()).optional(),
      memberIds: z.array(z.number().int()).optional().describe('Equipo del proyecto nuevo'),
    },
    request: ({ leadId, ...body }) => ({ method: 'POST', path: `/ventas/leads/${leadId}/convert`, body }),
  },
  {
    name: 'ventas_lead_action_add',
    description: 'Agrega una próxima acción a un lead. Si tiene dueAt y un responsable configurado en Ventas, crea también una tarea futura vinculada.',
    inputSchema: {
      leadId: z.number().int(),
      title: z.string(),
      dueAt: z.string().optional().describe('YYYY-MM-DD'),
      ownerId: z.number().int().optional().describe('Default: el usuario conectado'),
    },
    request: ({ leadId, ...body }) => ({ method: 'POST', path: `/ventas/leads/${leadId}/actions`, body }),
  },
  {
    name: 'ventas_lead_action_resolve',
    description: 'Marca una próxima acción como resuelta (y completa su tarea vinculada si seguía abierta).',
    inputSchema: { leadId: z.number().int(), actionId: z.number().int() },
    request: ({ leadId, actionId }) => ({ method: 'PATCH', path: `/ventas/leads/${leadId}/actions/${actionId}/resolve` }),
  },
  {
    name: 'ventas_lead_action_delete',
    description: 'Elimina una próxima acción de un lead.',
    inputSchema: { leadId: z.number().int(), actionId: z.number().int() },
    request: ({ leadId, actionId }) => ({ method: 'DELETE', path: `/ventas/leads/${leadId}/actions/${actionId}` }),
  },
  {
    name: 'ventas_lead_note_add',
    description: 'Agrega una nota manual al timeline de un lead.',
    inputSchema: { leadId: z.number().int(), content: z.string() },
    request: ({ leadId, content }) => ({ method: 'POST', path: `/ventas/leads/${leadId}/notes`, body: { content } }),
  },
  {
    name: 'ventas_lead_note_delete',
    description: 'Elimina una nota del timeline de un lead (solo el autor o un admin).',
    inputSchema: { leadId: z.number().int(), noteId: z.number().int() },
    request: ({ leadId, noteId }) => ({ method: 'DELETE', path: `/ventas/leads/${leadId}/notes/${noteId}` }),
  },
  {
    name: 'ventas_lead_research_run',
    description: 'Dispara una investigación IA de la empresa del lead (sitio web + Claude). Async: consultar con ventas_lead_research_get.',
    inputSchema: { leadId: z.number().int() },
    request: ({ leadId }) => ({ method: 'POST', path: `/ventas/leads/${leadId}/research` }),
  },
  {
    name: 'ventas_lead_research_get',
    description: 'Obtiene la investigación IA más reciente de un lead (o su progreso si sigue corriendo).',
    inputSchema: { leadId: z.number().int() },
    request: ({ leadId }) => ({ method: 'GET', path: `/ventas/leads/${leadId}/research` }),
  },
  {
    name: 'ventas_lead_research_report_generate',
    description: 'Genera (o regenera) el informe de diagnóstico para el cliente, en HTML persuasivo, a partir de la investigación ya hecha.',
    inputSchema: { leadId: z.number().int(), researchId: z.number().int(), instructions: z.string().optional() },
    request: ({ leadId, researchId, instructions }) => ({
      method: 'POST',
      path: `/ventas/leads/${leadId}/research/${researchId}/report`,
      body: { instructions },
    }),
  },
  {
    name: 'ventas_lead_research_report_update',
    description: 'Edita a mano el título/HTML del informe de diagnóstico ya generado (sin volver a llamar a la IA).',
    inputSchema: { leadId: z.number().int(), researchId: z.number().int(), title: z.string().optional(), html: z.string().optional() },
    request: ({ leadId, researchId, title, html }) => ({
      method: 'PATCH',
      path: `/ventas/leads/${leadId}/research/${researchId}/report`,
      body: { title, html },
    }),
  },
  {
    name: 'ventas_lead_proposals_list',
    description: 'Lista las versiones de propuesta de un lead (la más nueva primero). Cada una trae `plans` (planes con precio y servicios), `signatureId` y `doc`: el documento como lista de bloques (`doc.blocks`, el índice de cada uno es su `blockIndex` para ventas_lead_proposal_block_update). Las propuestas viejas traen `content` (HTML) y `doc` null. Si `pdfName` no es null, el equipo cargó un PDF final hecho por fuera: el cliente ve ese PDF, y `doc` es la versión anterior (los planes sí están al día).',
    inputSchema: { leadId: z.number().int() },
    request: ({ leadId }) => ({ method: 'GET', path: `/ventas/leads/${leadId}/proposals` }),
  },
  {
    name: 'ventas_signatures_list',
    description: 'Firmas comerciales configuradas en el workspace (la que cierra la propuesta, en el link público y el PDF): id, nombre, cargo. Para elegir el `signatureId` de una propuesta.',
    inputSchema: {},
    // `GET /workspaces/current` trae toda la configuración del workspace; el agente
    // solo necesita las firmas.
    run: async (_args, call) => {
      const res = await call('GET', '/workspaces/current')
      if (res.status >= 400) return res
      const list = Array.isArray(res.data?.salesSignatures) ? res.data.salesSignatures : []
      return { status: res.status, data: list.map(s => ({ id: s.id, label: s.label || null, name: s.name || null, role: s.role || null, email: s.email || null })) }
    },
  },
  {
    name: 'ventas_lead_proposal_create',
    description: 'Genera una propuesta nueva con IA a partir de 1 o más planes de precio. El precio de cada plan es exacto (lo define quien llama, nunca lo inventa la IA).',
    inputSchema: {
      leadId: z.number().int(),
      plans: z.array(planSchema).describe('Al menos 1 plan'),
      objectives: z.string().optional().describe('Objetivos del cliente para encuadrar la propuesta'),
      instructions: z.string().optional().describe('Indicaciones puntuales para esta generación'),
      title: z.string().optional(),
      signatureId: z.string().optional().describe('Firma con la que cierra (ver ventas_signatures_list). Sin esto queda sin firma elegida.'),
      quality: z.enum(['standard', 'max']).optional().describe('standard=Sonnet 5 (default, ~35s), max=Opus 5 (~90s, más caro)'),
    },
    request: ({ leadId, ...body }) => ({ method: 'POST', path: `/ventas/leads/${leadId}/proposals`, body }),
  },
  {
    name: 'ventas_lead_proposal_update',
    description: 'Edita una propuesta: título, status (draft/confirmed — confirmed habilita el link público), firma, o los planes (precio/moneda/+IVA/servicios). Los planes se emparejan POR POSICIÓN con los guardados (mismo orden que devuelve ventas_lead_proposals_list): en cada plan, lo que no mandes queda como está — para cambiar solo un precio alcanza con `[{ price: 450000 }, {}]`. Mandá siempre TODOS los planes: los que falten se eliminan. Para el texto del documento usá ventas_lead_proposal_block_update.',
    inputSchema: {
      leadId: z.number().int(),
      proposalId: z.number().int(),
      title: z.string().optional(),
      status: z.enum(['draft', 'confirmed']).optional(),
      signatureId: z.string().nullable().optional().describe('Firma (ver ventas_signatures_list); null la quita'),
      plans: z.array(planUpdateSchema).optional(),
    },
    run: async ({ leadId, proposalId, plans, ...rest }, call) => {
      const body = { ...rest }
      if (plans !== undefined) {
        if (!plans.length) return { status: 400, data: { error: 'Una propuesta necesita al menos un plan' } }
        const { proposal, error } = await findProposal(call, leadId, proposalId)
        if (error) return error
        const ids = [...new Set(plans.flatMap(p => p.serviceIds || []))]
        let catalogById = new Map()
        if (ids.length) {
          const catalog = await call('GET', '/services')
          if (catalog.status >= 400) return catalog
          catalogById = new Map((catalog.data || []).map(s => [s.id, s]))
          const unknown = ids.filter(id => !catalogById.has(id))
          if (unknown.length) return { status: 400, data: { error: `serviceIds que no están en el catálogo: ${unknown.join(', ')} (ver services_list)` } }
        }
        body.plans = mergeProposalPlans(proposal.plans, plans, catalogById)
      }
      return call('PATCH', `/ventas/leads/${leadId}/proposals/${proposalId}`, { body })
    },
  },
  {
    name: 'ventas_lead_proposal_block_update',
    description: `Edita UN bloque del documento de una propuesta, sin regenerarla con IA. Leé antes la propuesta con ventas_lead_proposals_list: \`blockIndex\` es la posición del bloque en \`doc.blocks\` (desde 0). Los campos que mandes en \`block\` reemplazan a los del bloque; los que no mandes quedan como están (un array —paragraphs, items— se reemplaza entero, no se agrega). Para corregir un párrafo mandá el array \`paragraphs\` completo con ese párrafo cambiado. La respuesta trae el bloque tal como quedó y \`warnings\` si algo se ignoró o recortó: revisalos. Solo propuestas con \`doc\` (las viejas en HTML se editan desde la app). Campos de cada tipo de bloque:\n${PROPOSAL_BLOCK_FIELDS}`,
    inputSchema: {
      leadId: z.number().int(),
      proposalId: z.number().int(),
      blockIndex: z.number().int().min(0).describe('Posición del bloque en doc.blocks (desde 0)'),
      block: z.record(z.string(), z.any()).describe('Los campos a cambiar, ej. { "paragraphs": ["…", "…"] }. `type` solo si querés cambiar el tipo de bloque.'),
    },
    run: async ({ leadId, proposalId, blockIndex, block }, call) => {
      const { proposal, error } = await findProposal(call, leadId, proposalId)
      if (error) return error
      const doc = proposal.doc
      if (!doc || !Array.isArray(doc.blocks)) {
        return { status: 400, data: { error: 'Esta propuesta es del formato viejo (HTML, sin bloques): se edita desde la app' } }
      }
      if (blockIndex >= doc.blocks.length) {
        return { status: 400, data: { error: `La propuesta tiene ${doc.blocks.length} bloques (blockIndex 0 a ${doc.blocks.length - 1})` } }
      }
      const edit = applyProposalBlockEdit(doc.blocks[blockIndex], block, proposal.plans)
      if (edit.error) return { status: 400, data: { error: edit.error } }
      if (proposal.pdfName) edit.warnings.push(`Esta propuesta tiene un PDF final cargado (${proposal.pdfName}): el cliente ve ese PDF, así que este cambio NO le aparece. Para que lo vea, hay que subir un PDF nuevo o quitarlo desde la app.`)
      const blocks = doc.blocks.map((b, i) => (i === blockIndex ? edit.block : b))
      const res = await call('PATCH', `/ventas/leads/${leadId}/proposals/${proposalId}`, { body: { doc: { ...doc, blocks } } })
      if (res.status >= 400) return res
      // Solo el bloque editado: devolver la propuesta entera le cuesta al agente
      // todo el documento en tokens para confirmar un párrafo.
      return {
        status: res.status,
        data: { proposalId, blockIndex, block: res.data?.doc?.blocks?.[blockIndex] ?? edit.block, warnings: edit.warnings },
      }
    },
  },
  {
    name: 'ventas_lead_proposal_delete',
    description: 'Elimina una versión de propuesta.',
    inputSchema: { leadId: z.number().int(), proposalId: z.number().int() },
    request: ({ leadId, proposalId }) => ({ method: 'DELETE', path: `/ventas/leads/${leadId}/proposals/${proposalId}` }),
  },

  // ── WhatsApp (Ventas o el de un proyecto) ─────────────────────────────────
  // Todas aceptan `projectId`: sin él apuntan al WhatsApp de Ventas (/whatsapp),
  // con él al del proyecto (/whatsapp-proyectos/projects/:id), por las mismas
  // llaves que su dueño (flag, acceso al módulo, sección del proyecto prendida).
  // Mensajes: solo texto libre dentro de la ventana de 24hs (sin plantillas, que
  // tienen costo, ni adjuntos). Conectar o desconectar el número es de una
  // persona: la API responde 403 HUMAN_ONLY.
  {
    name: 'whatsapp_conversations_list',
    description: 'Conversaciones de WhatsApp, más reciente primero (las fijadas arriba). Sin `projectId` = el WhatsApp de Ventas (el número de la agencia); con `projectId` = el número de ese cliente; `allProjects: true` = la bandeja de todos los proyectos con WhatsApp (cada fila trae su `project`: usá ese id en las demás tools). Cada una trae: contacto/empresa vinculados (solo Ventas), leadId, último mensaje, `awaitingReply` (el último mensaje es del contacto: espera respuesta), `unread` (para la persona dueña del token), `sessionExpiresAt` (hasta cuándo se puede responder; null = ventana vencida, no se puede mandar texto libre), `botEnabled` (true = el bot la atiende), `botReplyDueAt` (el bot está esperando a que un agente la tome: si nadie la toma, responde él a esa hora), `agentControl` (el agente que la tiene tomada, si hay) y `attribution` (de dónde vino el contacto: `origin` google_ads | meta_ads | organico | redes_sociales | email | sitio_web | directo_desconocido, `campaign`, `manual` = corregido a mano; null = conversación sin atribuir). El detalle completo está en whatsapp_conversation_messages.',
    inputSchema: {
      projectId: WA_PROJECT_ID,
      allProjects: z.boolean().optional().describe('true = las conversaciones de todos los proyectos con WhatsApp que podés ver (no se combina con projectId)'),
      mine: z.boolean().optional().describe('true = solo las que tenés tomadas vos (incluye las que tu dueño te asignó desde la app). Es tu bandeja de trabajo.'),
      q: z.string().optional().describe('Busca por nombre/teléfono/empresa del contacto o por el texto de cualquier mensaje'),
      blocked: z.boolean().optional().describe('true = solo las marcadas como spam (por default se excluyen)'),
    },
    request: ({ projectId, allProjects, mine, q, blocked }) => ({
      method: 'GET',
      path: allProjects && projectId == null ? '/whatsapp-proyectos/conversations' : waPath(projectId, '/conversations'),
      query: { mine: mine ? 'true' : undefined, q, blocked: blocked ? 'true' : undefined },
    }),
  },
  {
    name: 'whatsapp_conversation_messages',
    description: 'Mensajes de una conversación (los más nuevos, en orden cronológico) + datos de la conversación (contacto, leadId, sessionExpiresAt, botEnabled, agentControl, `attribution`: origen del contacto con su `detail` — anuncio de Meta o UTM/gclid/página del link de seguimiento). `direction`: "in" = el contacto, "out" = nosotros; `senderType` de los "out": "user" (el equipo; si trae `senderAgent` lo escribió un agente), "bot", "system" (automatización), "app_echo" (a mano desde el celular). Para ver más viejos, pasá `before` = id del mensaje más viejo que ya tenés. Una conversación de un proyecto se lee con su `projectId`.',
    inputSchema: {
      projectId: WA_PROJECT_ID,
      conversationId: z.number().int(),
      before: z.number().int().optional(),
      limit: z.number().int().min(1).max(100).optional().describe('Default 50'),
    },
    request: ({ projectId, conversationId, before, limit }) => ({ method: 'GET', path: waPath(projectId, `/conversations/${conversationId}/messages`), query: { before, limit } }),
  },
  {
    name: 'whatsapp_conversation_take_control',
    description: 'Toma la conversación: el bot deja de responder ahí y queda a tu nombre como agente. Usala ANTES de leer y redactar una respuesta, así el bot no contesta mientras tanto. (whatsapp_message_send también la toma sola.)',
    inputSchema: { projectId: WA_PROJECT_ID, conversationId: z.number().int() },
    request: ({ projectId, conversationId }) => ({ method: 'PATCH', path: waPath(projectId, `/conversations/${conversationId}/bot`), body: { botEnabled: false } }),
  },
  {
    name: 'whatsapp_conversation_return_to_bot',
    description: 'Devuelve la conversación al bot: vuelve a responder solo los mensajes entrantes (si el bot del ámbito está prendido). Solo si el usuario lo pide. `note` le deja al bot una indicación para esta conversación (ej. "ya le pasé el presupuesto, si pregunta por plazos decile 10 días"). `replyNow: true` hace que el bot conteste ya el último mensaje del contacto si quedó sin respuesta y la ventana de 24hs sigue abierta (`replying` en la respuesta dice si lo va a hacer); gasta IA.',
    inputSchema: {
      projectId: WA_PROJECT_ID,
      conversationId: z.number().int(),
      note: z.string().max(1000).optional().describe('Indicación para el bot en esta conversación (la ve solo el bot, no el contacto)'),
      replyNow: z.boolean().optional().describe('true = que el bot responda ya el último mensaje pendiente'),
    },
    request: ({ projectId, conversationId, note, replyNow }) => ({
      method: 'PATCH', path: waPath(projectId, `/conversations/${conversationId}/bot`),
      body: { botEnabled: true, botNote: note, replyNow: replyNow ? true : undefined },
    }),
  },
  {
    name: 'whatsapp_message_send',
    description: 'Manda un mensaje de texto al contacto por WhatsApp, a nombre de la persona dueña del token (queda rotulado como escrito por vos, su agente). LO RECIBE UNA PERSONA REAL: en Ventas, un prospecto de la agencia; en un proyecto (`projectId`), un cliente de NUESTRO cliente, que escribe al número de esa marca — respondé como la marca, nunca como la agencia. Solo funciona dentro de la ventana de 24hs desde el último mensaje del contacto (`sessionExpiresAt` no null); fuera de ella devuelve 400 SESSION_WINDOW_EXPIRED. También toma la conversación: el bot deja de responder ahí.',
    inputSchema: {
      projectId: WA_PROJECT_ID,
      conversationId: z.number().int(),
      text: z.string().describe('Texto plano. WhatsApp admite *negrita*, _cursiva_ y saltos de línea.'),
    },
    request: ({ projectId, conversationId, text }) => ({ method: 'POST', path: waPath(projectId, `/conversations/${conversationId}/messages`), body: { content: text } }),
  },
  {
    name: 'whatsapp_conversation_pin',
    description: 'Fija la conversación arriba de la lista (pin compartido: lo ve todo el equipo, no es una preferencia tuya). Usala para destacar algo urgente o que necesita seguimiento.',
    inputSchema: { projectId: WA_PROJECT_ID, conversationId: z.number().int() },
    request: ({ projectId, conversationId }) => ({ method: 'PATCH', path: waPath(projectId, `/conversations/${conversationId}/pin`), body: { pinned: true } }),
  },
  {
    name: 'whatsapp_conversation_unpin',
    description: 'Le quita el pin a la conversación.',
    inputSchema: { projectId: WA_PROJECT_ID, conversationId: z.number().int() },
    request: ({ projectId, conversationId }) => ({ method: 'PATCH', path: waPath(projectId, `/conversations/${conversationId}/pin`), body: { pinned: false } }),
  },

  // ── Bot de WhatsApp (uno por ámbito: Ventas o cada proyecto) ──────────────
  // Configurar tiene costo real (IA por cada mensaje entrante): en un proyecto lo
  // hace su equipo o un admin. Cuando un agente prende/pausa el bot o le cambia
  // el modelo o el tope, se avisa al equipo (WHATSAPP_BOT_CHANGED).
  {
    name: 'whatsapp_bot_models',
    description: 'Catálogo de modelos de IA que puede usar el bot, con su precio y el costo estimado cada 1.000 respuestas (calculado con el promedio real de tokens de este bot, o de sus pruebas, o un perfil típico si no hay datos: ver `profile.source`). `current` es el que usa hoy. La clave de cada modelo es la que va en `model` de whatsapp_bot_config_update.',
    inputSchema: { projectId: WA_PROJECT_ID },
    request: ({ projectId }) => ({ method: 'GET', path: waPath(projectId, '/bot/models') }),
  },
  {
    name: 'whatsapp_bot_config_get',
    description: 'Configuración del bot: `enabled` (si responde), `prompt` (personalidad e instrucciones), `examples` (pares pregunta/respuesta de ejemplo), `blockedWords` (temas que no toca), `escalationWords` (palabras que lo hacen pasar a una persona), `handoffMessage` (lo que dice al derivar), `onlyNewConversations`, `agentWaitMins` (minutos que espera a que un agente tome el chat antes de contestar él), `model`, horario (`scheduleMode` always|hours, `schedule`, `outOfHoursMessage`), `stopOnHumanReply` (se retira si alguien del equipo responde, incluso desde el celular) y `monthlyCostCapUsd` (tope de gasto de IA del mes; null = sin tope). Si nunca se configuró, devuelve los valores por defecto con el bot apagado.',
    inputSchema: { projectId: WA_PROJECT_ID },
    request: ({ projectId }) => ({ method: 'GET', path: waPath(projectId, '/bot') }),
  },
  {
    name: 'whatsapp_bot_config_update',
    description: 'Edita la configuración del bot. Solo cambia las claves que mandes; el resto queda como está. Para prenderlo o pausarlo usá whatsapp_bot_set_status. Cambiar `model` o `monthlyCostCapUsd` le avisa al equipo. Listas (`examples`, `blockedWords`, `escalationWords`, `schedule`) se REEMPLAZAN enteras: leé antes con whatsapp_bot_config_get y mandá la lista completa. Antes de guardar un prompt nuevo conviene probarlo con whatsapp_bot_test.',
    inputSchema: {
      projectId: WA_PROJECT_ID,
      prompt: z.string().max(20000).optional().describe('Personalidad e instrucciones del bot (qué es el negocio, tono, qué puede y qué no puede responder)'),
      examples: z.array(z.object({ question: z.string(), answer: z.string() })).max(20).optional().describe('Hasta 20 ejemplos de cómo responder (≤500 caracteres cada campo)'),
      blockedWords: z.array(z.string()).max(50).optional().describe('Temas o palabras que el bot no toca'),
      escalationWords: z.array(z.string()).max(50).optional().describe('Si el contacto las dice, el bot pasa la conversación a una persona'),
      handoffMessage: z.string().max(500).nullable().optional().describe('Lo que le dice al contacto cuando deriva a una persona'),
      onlyNewConversations: z.boolean().optional().describe('true = solo atiende conversaciones nuevas, no las que ya existían'),
      agentWaitMins: z.number().int().min(0).max(60).optional().describe('Minutos que espera a que un agente tome la conversación antes de responder él (0 = al instante)'),
      model: z.string().optional().describe('Clave del modelo (ver whatsapp_bot_models)'),
      scheduleMode: z.enum(['always', 'hours']).optional().describe('always = responde siempre; hours = solo dentro del horario'),
      schedule: z.array(z.object({
        day: z.number().int().min(0).max(6).describe('0 = domingo … 6 = sábado'),
        from: z.string().describe('HH:MM'),
        to: z.string().describe('HH:MM (24:00 para cerrar a medianoche)'),
      })).optional().describe('Franjas de atención en la zona horaria del workspace (hasta 4 por día; una que cruza la medianoche va como dos)'),
      outOfHoursMessage: z.string().max(500).nullable().optional().describe('Lo que contesta fuera de horario (como mucho una vez cada 12 h por conversación); null = no contesta'),
      stopOnHumanReply: z.boolean().optional().describe('true = el bot se retira de una conversación cuando alguien del equipo responde'),
      monthlyCostCapUsd: z.number().min(0).nullable().optional().describe('Tope de gasto de IA del bot en el mes, en USD; null o 0 = sin tope'),
    },
    run: async ({ projectId, ...changes }, call) => {
      const current = await call('GET', waPath(projectId, '/bot'))
      if (current.status >= 400) return current
      return call('PUT', waPath(projectId, '/bot'), { body: { ...botConfigBody(current.data), ...changes } })
    },
  },
  {
    name: 'whatsapp_bot_set_status',
    description: 'Prende (`enabled: true`) o pausa (`enabled: false`) el bot. Prendido, responde solo los mensajes entrantes con IA (gasta por cada mensaje) dentro de su horario. Le avisa al equipo. Confirmalo con el usuario antes.',
    inputSchema: { projectId: WA_PROJECT_ID, enabled: z.boolean() },
    run: async ({ projectId, enabled }, call) => {
      const current = await call('GET', waPath(projectId, '/bot'))
      if (current.status >= 400) return current
      const res = await call('PUT', waPath(projectId, '/bot'), { body: { ...botConfigBody(current.data), enabled } })
      if (res.status >= 400) return res
      return { status: res.status, data: { enabled: res.data?.enabled } }
    },
  },
  {
    name: 'whatsapp_bot_test',
    description: 'Prueba el bot sin mandar nada por WhatsApp: le pasás una conversación de ejemplo y devuelve lo que respondería (`replyText`, si derivaría a una persona y por qué) y el costo de la prueba (`usage`). Usa la configuración guardada, con lo que mandes en `config` encima (así se prueba un prompt antes de guardarlo). GASTA IA REAL y cuenta para el tope mensual del bot: no hagas decenas de pruebas.',
    inputSchema: {
      projectId: WA_PROJECT_ID,
      messages: z.array(z.object({
        role: z.enum(['cliente', 'bot']),
        text: z.string().max(2000),
      })).min(1).max(30).describe('La conversación de prueba en orden; el último suele ser del cliente'),
      config: z.object({
        prompt: z.string().optional(),
        examples: z.array(z.object({ question: z.string(), answer: z.string() })).optional(),
        blockedWords: z.array(z.string()).optional(),
        escalationWords: z.array(z.string()).optional(),
        handoffMessage: z.string().optional(),
        model: z.string().optional(),
      }).optional().describe('Cambios a probar sobre la configuración guardada (no se guardan)'),
    },
    run: async ({ projectId, messages, config = {} }, call) => {
      const current = await call('GET', waPath(projectId, '/bot'))
      if (current.status >= 400) return current
      const saved = botConfigBody(current.data)
      const testConfig = {
        prompt: saved.prompt, examples: saved.examples, blockedWords: saved.blockedWords,
        escalationWords: saved.escalationWords, handoffMessage: saved.handoffMessage, model: saved.model,
        ...config,
      }
      return call('POST', waPath(projectId, '/bot/test'), { body: { config: testConfig, messages } })
    },
  },
  {
    name: 'whatsapp_bot_documents_list',
    description: 'Base de conocimiento del bot: los documentos (PDF, DOCX, TXT) de los que saca información para responder, con su estado y cuánto texto se extrajo.',
    inputSchema: { projectId: WA_PROJECT_ID },
    request: ({ projectId }) => ({ method: 'GET', path: waPath(projectId, '/bot/documents') }),
  },
  {
    name: 'whatsapp_bot_documents_upload',
    description: 'Suma un documento (PDF, DOCX o TXT) a la base de conocimiento del bot. Mandá exactamente uno de: `content` (texto plano, se guarda como .txt), `contentBase64` (el archivo en base64, hasta ~700 KB) o `url` (pública, para archivos más grandes). Un documento largo se resume con IA al subirlo (gasta).',
    inputSchema: {
      projectId: WA_PROJECT_ID,
      name: z.string().describe('Nombre con extensión: .pdf, .docx o .txt (ej. "Lista de precios 2027.pdf")'),
      content: z.string().optional(),
      contentBase64: z.string().optional(),
      url: z.string().optional(),
    },
    request: ({ projectId, ...body }) => ({ method: 'POST', path: waPath(projectId, '/bot/documents/direct'), body }),
  },
  {
    name: 'whatsapp_bot_documents_delete',
    description: 'Saca un documento de la base de conocimiento del bot (se borra; no hay papelera). Confirmalo con el usuario antes.',
    inputSchema: { projectId: WA_PROJECT_ID, documentId: z.number().int() },
    request: ({ projectId, documentId }) => ({ method: 'DELETE', path: waPath(projectId, `/bot/documents/${documentId}`) }),
  },
  {
    name: 'whatsapp_bot_escalations',
    description: 'Últimos casos en los que el bot pasó una conversación a una persona (baja confianza, palabra de derivación, tema bloqueado), con el motivo. Sirve para ver qué no sabe responder y mejorar el prompt, los ejemplos o los documentos.',
    inputSchema: { projectId: WA_PROJECT_ID },
    request: ({ projectId }) => ({ method: 'GET', path: waPath(projectId, '/bot/escalations') }),
  },
  {
    name: 'whatsapp_bot_usage',
    description: 'Consumo del mes: `ai` (tokens y costo en USD del bot: respuestas, pruebas y resúmenes de documentos), `meta` (estimación de lo que cobra Meta por los mensajes del número) y `budget` (tope mensual de tokens de IA de TODO el workspace; solo en el mes en curso).',
    inputSchema: {
      projectId: WA_PROJECT_ID,
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional().describe('YYYY-MM; default el mes en curso'),
    },
    request: ({ projectId, month }) => ({ method: 'GET', path: waPath(projectId, '/bot/usage'), query: { month } }),
  },

  // ── Equipo y Productividad ────────────────────────────────────────────────
  {
    name: 'team_list',
    description: 'Lista todo el equipo del workspace: nombre, email, rol (owner/admin/member), rol de equipo (ej. "CM", "Pasante") y roles adicionales, activo/inactivo. Las cuentas asignadas a cada persona se ven cruzando esto con list_projects (cada proyecto trae su equipo).',
    inputSchema: {},
    request: () => ({ method: 'GET', path: '/workspaces/current/members' }),
  },
  {
    name: 'team_attendance',
    description: 'Asistencia y tardanzas de una persona: hora de ingreso por día, horario pactado, minutos de tardanza (con tolerancia del workspace) y % de puntualidad. Requiere admin/owner. No incluye hora de salida (el producto no la trackea, solo el login).',
    inputSchema: { userId: z.number().int() },
    request: ({ userId }) => ({ method: 'GET', path: `/admin/rrhh/user-summary/${userId}` }),
  },
  {
    name: 'team_task_history',
    description: 'Listado detallado de tareas (no agregado): título, proyecto, responsable, estado, fecha de creación/inicio/fin, duración real trabajada y pausas con fecha (sin motivo — solo bloquear pide motivo). El motivo de bloqueo solo viaja si la tarea está bloqueada ahora mismo (no hay historial de bloqueos pasados). Sin "fecha límite" ni "duración estimada": el producto no los captura. Requiere admin/owner. Útil para reportes de productividad, tendencias semana a semana e historial de completadas.',
    inputSchema: {
      userId: z.number().int().optional().describe('Sin esto, de todo el workspace'),
      from: z.string().optional().describe('YYYY-MM-DD, default hace 30 días'),
      to:   z.string().optional().describe('YYYY-MM-DD, default hoy'),
    },
    request: ({ userId, from, to }) => ({ method: 'GET', path: '/admin/productivity/tasks', query: { userId, from, to } }),
  },
  {
    name: 'services_list',
    description: 'Catálogo de servicios del workspace (id + nombre) — para resolver el serviceId antes de usar project_update_services.',
    inputSchema: {},
    request: () => ({ method: 'GET', path: '/services' }),
  },
  {
    name: 'project_update_services',
    description: 'Reemplaza la lista COMPLETA de servicios contratados de un proyecto (ej. sumarle "Meta" a una cuenta). No es aditivo: hay que mandar todos los serviceIds que debe tener el proyecto, no solo el nuevo — leé primero list_projects (ya trae los servicios actuales de cada proyecto) o services_list para resolver los ids. Requiere admin/owner.',
    inputSchema: {
      ...projectIdParam,
      serviceIds: z.array(z.number().int()).describe('Lista COMPLETA de IDs de servicio que debe tener el proyecto (reemplaza, no suma)'),
    },
    request: ({ projectId, serviceIds }) => ({ method: 'PUT', path: `/projects/${projectId}`, body: { serviceIds } }),
  },

  // ── Nube del proyecto (Archivos, repositorio tipo Drive sobre R2) ───────
  {
    name: 'project_files_list',
    description: 'Lista UN nivel de la Nube del proyecto (carpetas + archivos, no recursivo) y el breadcrumb de dónde estás parado. Sin `parentId` devuelve la raíz; cada carpeta de la respuesta trae su `id` para volver a llamar y bajar un nivel. Para encontrar algo por nombre sin navegar carpeta por carpeta usá project_files_search.',
    inputSchema: {
      ...projectIdParam,
      parentId: z.number().int().optional().describe('ID de la carpeta a abrir; omitido = raíz del proyecto'),
    },
    request: ({ projectId, parentId }) => ({ method: 'GET', path: `/projects/${projectId}/files`, query: { parentId } }),
  },
  {
    name: 'project_files_search',
    description: 'Busca por nombre en toda la Nube del proyecto (cualquier nivel de anidamiento, hasta 50 resultados). Cada resultado trae su `path` (breadcrumb) para saber en qué carpeta está. Es la forma rápida de ubicar un archivo sin recorrer el árbol.',
    inputSchema: {
      ...projectIdParam,
      q: z.string().describe('Texto a buscar en el nombre del archivo o carpeta'),
    },
    request: ({ projectId, q }) => ({ method: 'GET', path: `/projects/${projectId}/files/search`, query: { q } }),
  },
  {
    name: 'project_file_read',
    description: 'Lee el CONTENIDO de un archivo de la Nube como texto: texto plano, markdown, CSV, JSON, XML y similares salen tal cual; de un PDF o un DOCX se extrae el texto. Devuelve `content` (truncado a 200.000 caracteres, con `truncated: true` si se cortó), `charCount` y `format`. Las imágenes, videos y binarios no se pueden leer (415): si necesitás uno, pasale a la persona el nombre y la carpeta para que lo abra en la app.',
    inputSchema: {
      ...projectIdParam,
      fileId: z.number().int().describe('ID del archivo (de project_files_list o project_files_search)'),
    },
    request: ({ projectId, fileId }) => ({ method: 'GET', path: `/projects/${projectId}/files/${fileId}/content` }),
  },
  {
    name: 'project_file_upload',
    description: 'Sube un archivo a la Nube del proyecto (queda para todo el equipo). Mandá exactamente UNA fuente: `content` (texto: informes, borradores, markdown, CSV, JSON — lo más común), `contentBase64` (binario chico: el request entero no puede pasar de ~1MB) o `url` (archivo público descargable, hasta 25MB). El destino sale de `parentId` (una carpeta que ya existe) o de `folderPath` ("Informes/2026", se crea sola); sin ninguno de los dos va a la raíz. No se aceptan HTML ni SVG. Si el archivo es el resultado de una tarea puntual, mejor usá task_attach_file: lo guarda igual en la Nube pero además lo deja colgado de la tarea.',
    inputSchema: {
      ...projectIdParam,
      name: z.string().describe('Nombre del archivo con extensión, ej. "informe-octubre.md". La extensión define el tipo si no se puede detectar.'),
      content: z.string().optional().describe('Contenido de texto del archivo'),
      contentBase64: z.string().optional().describe('Contenido binario en base64'),
      url: z.string().optional().describe('URL pública http(s) del archivo a descargar'),
      mimeType: z.string().optional().describe('Opcional: tipo MIME, si la extensión no alcanza'),
      parentId: z.number().int().optional().describe('Carpeta destino que ya existe (de project_files_list)'),
      folderPath: z.string().optional().describe('Ruta de carpetas destino separada por "/" (ej. "Informes/2026"); se crean las que falten'),
    },
    request: ({ projectId, ...body }) => ({ method: 'POST', path: `/projects/${projectId}/files/direct`, body }),
  },
  {
    name: 'project_folder_create',
    description: 'Crea una carpeta en la Nube del proyecto. Para subir a una ruta nueva no hace falta: project_file_upload con `folderPath` crea las carpetas que falten.',
    inputSchema: {
      ...projectIdParam,
      name: z.string().describe('Nombre de la carpeta'),
      parentId: z.number().int().optional().describe('Carpeta padre; omitido = raíz del proyecto'),
    },
    request: ({ projectId, name, parentId }) => ({ method: 'POST', path: `/projects/${projectId}/files/folders`, body: { name, parentId } }),
  },
  {
    name: 'project_file_update',
    description: 'Renombra y/o mueve un archivo o una carpeta de la Nube (mandá `name`, `parentId` o los dos). `parentId: null` lo manda a la raíz. Mover una carpeta se lleva todo su contenido. Estás tocando archivos de todo el equipo: confirmá con la persona antes de reordenar cosas que no creaste vos.',
    inputSchema: {
      ...projectIdParam,
      itemId: z.number().int().describe('ID del archivo o carpeta'),
      name: z.string().optional().describe('Nombre nuevo'),
      parentId: z.number().int().nullable().optional().describe('Carpeta destino; null = raíz del proyecto'),
    },
    request: ({ projectId, itemId, name, parentId }) => ({
      method: 'PATCH', path: `/projects/${projectId}/files/${itemId}`,
      body: { name, parentId },
    }),
  },
  {
    name: 'project_file_delete',
    description: 'Manda un archivo o una carpeta de la Nube a la papelera del proyecto (borrar una carpeta se lleva todo su contenido). Es reversible con project_file_restore mientras esté en la papelera; vaciarla del todo solo se hace desde la app y es definitivo. CONFIRMÁ SIEMPRE con la persona antes de borrar algo que no subiste vos.',
    inputSchema: {
      ...projectIdParam,
      itemId: z.number().int().describe('ID del archivo o carpeta'),
    },
    request: ({ projectId, itemId }) => ({ method: 'DELETE', path: `/projects/${projectId}/files/${itemId}` }),
  },
  {
    name: 'project_files_trash',
    description: 'Lista lo que está en la papelera de la Nube del proyecto (solo las raíces: una carpeta borrada aparece como una fila, no una por archivo). Sirve para recuperar algo borrado por error con project_file_restore.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/projects/${projectId}/files/trash` }),
  },
  {
    name: 'project_file_restore',
    description: 'Saca de la papelera un archivo o una carpeta (con todo su contenido) y lo devuelve a su lugar. Si su carpeta original ya no existe, vuelve a la raíz del proyecto.',
    inputSchema: {
      ...projectIdParam,
      itemId: z.number().int().describe('ID del archivo o carpeta en la papelera (de project_files_trash)'),
    },
    request: ({ projectId, itemId }) => ({ method: 'POST', path: `/projects/${projectId}/files/${itemId}/restore` }),
  },

  // ── Mailing (Marketing → Mailing; requiere el flag `mailing`) ───────────
  // Un agente arma y prueba borradores, lee métricas, segmenta, da de baja, suma
  // contactos de a 50 (suscriptos, con consentSource 'agent') y LANZA, reanuda o
  // cancela campañas (cuando lanza o programa, el equipo del proyecto recibe un
  // aviso MAILING_LAUNCHED). Las importaciones masivas, cambiar un email o
  // re-suscribir, borrar contactos o una campaña lanzada y las credenciales los
  // hace una persona: la API responde 403 HUMAN_ONLY a esas acciones vía MCP.
  {
    name: 'mailing_config_get',
    description: 'Cómo manda mails un proyecto: proveedor (resend/ses/smtp), remitente, dirección del pie, pie de marca (`brandFooter`: firma + redes que se agregan solas a cada campaña), tope diario, ventana horaria, calentamiento y si la configuración está verificada (`status: active`). Nunca trae credenciales. Si `status` no es `active`, ninguna campaña puede lanzarse ni salir.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/mailing/config` }),
  },
  {
    name: 'mailing_lists_list',
    description: 'Las bases de contactos del proyecto con cuántos suscriptos tiene cada una (`subscribed`) y el total, más el conteo de contactos del proyecto por estado. Los ids se usan en includeListIds/excludeListIds de una campaña.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/mailing/lists` }),
  },
  {
    name: 'mailing_contacts_list',
    description: 'Contactos del proyecto (email, nombre, estado, bases). Paginado. Solo lectura.',
    inputSchema: {
      ...projectIdParam,
      listId:   z.number().int().optional().describe('Solo los de esta base'),
      status:   z.enum(['pending', 'subscribed', 'unsubscribed', 'bounced', 'complained']).optional(),
      q:        z.string().optional().describe('Búsqueda por email o nombre'),
      page:     z.number().int().optional(),
      pageSize: z.number().int().optional().describe('10 a 200 (default 50)'),
    },
    request: ({ projectId, ...query }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/mailing/contacts`, query }),
  },
  {
    name: 'mailing_campaigns_list',
    description: 'Campañas del proyecto con estado (draft/scheduled/sending/paused/sent/cancelled) y contadores: destinatarios, enviados, aperturas y clics ÚNICOS, rebotes, quejas, bajas.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/mailing/campaigns` }),
  },
  {
    name: 'mailing_campaign_get',
    description: 'Una campaña completa: asunto(s), preheader, bloques del contenido, bases incluidas/excluidas, test A/B y, si es un reenvío, de qué campaña.',
    inputSchema: { ...projectIdParam, campaignId: z.number().int() },
    request: ({ projectId, campaignId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/mailing/campaigns/${campaignId}` }),
  },
  {
    name: 'mailing_campaign_stats',
    description: 'Métricas de una campaña lanzada: progreso por estado (cuántos en cola, enviados, fallidos), capacidad diaria y fecha estimada de fin, clics por link, aperturas por hora, resultado del test A/B por variante y cuántos no abrieron (`nonOpeners`, para un reenvío). Las aperturas son estimadas (Apple Mail las infla): los clics son el dato confiable.',
    inputSchema: { ...projectIdParam, campaignId: z.number().int() },
    request: ({ projectId, campaignId }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/mailing/campaigns/${campaignId}/stats` }),
  },
  {
    name: 'mailing_campaign_recipients',
    description: 'Destinatarios de una campaña lanzada, uno por uno (contactId, email, estado del envío, cuándo abrió / hizo clic, variante A/B, error). Con `filter: "clicked"` u `"opened"` + mailing_list_members se arma un segmento.',
    inputSchema: {
      ...projectIdParam,
      campaignId: z.number().int(),
      filter: z.enum(['opened', 'clicked', 'unsubscribed', 'held', 'queued', 'sent', 'delivered', 'failed', 'bounced', 'complained', 'cancelled']).optional(),
      q:      z.string().optional().describe('Búsqueda por email'),
      page:   z.number().int().optional(),
    },
    request: ({ projectId, campaignId, ...query }) => ({ method: 'GET', path: `/marketing/projects/${projectId}/mailing/campaigns/${campaignId}/recipients`, query }),
  },
  {
    name: 'mailing_campaign_create',
    description: 'Crea una campaña en BORRADOR con un contenido de arranque. Después se completa con mailing_campaign_update. No manda nada.',
    inputSchema: { ...projectIdParam, name: z.string().describe('Nombre interno (no lo ve el destinatario)') },
    request: ({ projectId, name }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/mailing/campaigns`, body: { name } }),
  },
  {
    name: 'mailing_campaign_update',
    description: 'Edita un borrador (o una programada). Una clave ausente no se toca. `blocks` REEMPLAZA el contenido completo: es un array de bloques en orden, cada uno uno de: {type:"heading", text, align?:"left|center|right", size?:"lg|sm"} · {type:"text", text} (texto plano; párrafos separados por línea en blanco) · {type:"image", url (https, pública), alt?, href?, width?: 20-100, align?} · {type:"button", label, href, color?:"#RRGGBB", align?} · {type:"divider"} · {type:"spacer", height?: 8-80} · {type:"social", links:[{network, url}], style?:"color|dark|gray", align?} (fila de íconos de redes; network: instagram, facebook, linkedin, tiktok, youtube, x, threads, whatsapp, pinterest, website, email; url acepta la URL, el @usuario, un dominio, un email o un número de WhatsApp). Variables en los textos: {{nombre}}, {{apellido}}, {{email}}, {{campo.x}}, con default {{nombre|hola}}. El pie con dirección y link de baja se agrega solo, y también el pie de marca del proyecto (firma + redes, ver `brandFooter` en mailing_config_get) salvo que `showBrandFooter: false` lo saque de esta campaña: no repitas las redes en un bloque si el pie ya las trae. Test A/B de asunto: `subjectB` + `abTestPercent` (10, 20, 30, 50 o 100) + `abWaitHours` (1-72); `subjectB: null` lo apaga.',
    inputSchema: {
      ...projectIdParam,
      campaignId:     z.number().int(),
      name:           z.string().optional(),
      subject:        z.string().optional(),
      preheader:      z.string().optional().describe('Texto de vista previa al lado del asunto'),
      blocks:         z.array(z.record(z.any())).optional(),
      showBrandFooter: z.boolean().optional().describe('false = esta campaña va sin el pie de marca (firma + redes) del proyecto'),
      includeListIds: z.array(z.number().int()).optional().describe('Bases a las que se manda (alguna de ellas)'),
      excludeListIds: z.array(z.number().int()).optional().describe('…excepto quienes estén en estas'),
      subjectB:       z.string().nullable().optional(),
      abTestPercent:  z.number().int().nullable().optional(),
      abWaitHours:    z.number().int().optional(),
    },
    request: ({ projectId, campaignId, ...body }) => ({ method: 'PATCH', path: `/marketing/projects/${projectId}/mailing/campaigns/${campaignId}`, body }),
  },
  {
    name: 'mailing_campaign_duplicate',
    description: 'Copia una campaña (cualquiera, también una ya enviada) como borrador nuevo.',
    inputSchema: { ...projectIdParam, campaignId: z.number().int() },
    request: ({ projectId, campaignId }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/mailing/campaigns/${campaignId}/duplicate` }),
  },
  {
    name: 'mailing_campaign_resend_non_openers',
    description: 'Arma un BORRADOR para reenviarle una campaña TERMINADA (status sent) a quienes la recibieron y no la abrieron. Conviene cambiarle el asunto con mailing_campaign_update antes de lanzarla.',
    inputSchema: { ...projectIdParam, campaignId: z.number().int().describe('La campaña original') },
    request: ({ projectId, campaignId }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/mailing/campaigns/${campaignId}/resend-non-openers` }),
  },
  {
    name: 'mailing_audience_count',
    description: 'Cuántos destinatarios tendría una campaña (suscriptos en alguna base incluida y en ninguna excluida, o los que no abrieron una campaña con `resendOfId`) y cuántos días tarda en salir con el tope diario.',
    inputSchema: {
      ...projectIdParam,
      includeListIds: z.array(z.number().int()).optional(),
      excludeListIds: z.array(z.number().int()).optional(),
      resendOfId:     z.number().int().optional(),
    },
    request: ({ projectId, ...body }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/mailing/audience`, body }),
  },
  {
    name: 'mailing_campaign_test',
    description: 'Manda la campaña como PRUEBA a 1-5 direcciones (con datos de ejemplo en las variables, sin tracking, sin consumir el tope). Con test A/B manda las dos versiones. Mandala solo a direcciones del equipo o del usuario, nunca a contactos del cliente.',
    inputSchema: { ...projectIdParam, campaignId: z.number().int(), emails: z.array(z.string()).describe('1 a 5 emails') },
    request: ({ projectId, campaignId, emails }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/mailing/campaigns/${campaignId}/test`, body: { emails } }),
  },
  {
    name: 'mailing_campaign_launch',
    description: 'LANZA una campaña en borrador (o adelanta una programada): manda mails REALES a todos los contactos de la audiencia y no se puede deshacer (solo pausar o cancelar lo que falta salir). Con `scheduledAt` futuro queda programada y sale a esa hora (la audiencia se resuelve en ese momento). Antes de lanzar: mailing_campaign_preview, mailing_audience_count y mailing_campaign_test, y lanzá solo si el usuario te lo pidió o te lo tiene indicado. Si falta algo (asunto, bases, remitente, configuración verificada) responde 400 con la lista `problems`. El equipo del proyecto recibe un aviso de que la lanzaste vos. Sale de a poco según el tope diario y la ventana horaria: seguila con mailing_campaign_stats.',
    inputSchema: {
      ...projectIdParam,
      campaignId:  z.number().int(),
      scheduledAt: z.string().optional().describe('Fecha y hora ISO 8601 con zona (ej. 2026-12-05T10:00:00-03:00) para programarla. Sin esto sale ahora.'),
    },
    request: ({ projectId, campaignId, scheduledAt }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/mailing/campaigns/${campaignId}/launch`, body: scheduledAt ? { scheduledAt } : {} }),
  },
  {
    name: 'mailing_campaign_resume',
    description: 'Reanuda una campaña PAUSADA (status paused): vuelve a mandar lo que faltaba salir.',
    inputSchema: { ...projectIdParam, campaignId: z.number().int() },
    request: ({ projectId, campaignId }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/mailing/campaigns/${campaignId}/resume` }),
  },
  {
    name: 'mailing_campaign_cancel',
    description: 'Cancela una campaña que está saliendo o pausada: lo que faltaba mandar ya no sale. No tiene vuelta atrás (para frenar un rato, mailing_campaign_pause). Lo ya enviado queda con sus métricas.',
    inputSchema: { ...projectIdParam, campaignId: z.number().int() },
    request: ({ projectId, campaignId }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/mailing/campaigns/${campaignId}/cancel` }),
  },
  {
    name: 'mailing_campaign_pause',
    description: 'Pausa una campaña que está saliendo: deja de mandar hasta que se reanude con mailing_campaign_resume.',
    inputSchema: { ...projectIdParam, campaignId: z.number().int() },
    request: ({ projectId, campaignId }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/mailing/campaigns/${campaignId}/pause` }),
  },
  {
    name: 'mailing_campaign_unschedule',
    description: 'Desprograma una campaña programada (status scheduled): vuelve a borrador y no sale. Se vuelve a programar con mailing_campaign_launch.',
    inputSchema: { ...projectIdParam, campaignId: z.number().int() },
    request: ({ projectId, campaignId }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/mailing/campaigns/${campaignId}/unschedule` }),
  },
  {
    name: 'mailing_campaign_delete',
    description: 'Borra una campaña en BORRADOR (una programada, desprogramala primero; una lanzada no: se llevaría sus métricas, eso lo hace una persona). Confirmá con la persona antes de borrar un borrador que no armaste vos.',
    inputSchema: { ...projectIdParam, campaignId: z.number().int() },
    request: ({ projectId, campaignId }) => ({ method: 'DELETE', path: `/marketing/projects/${projectId}/mailing/campaigns/${campaignId}` }),
  },
  {
    name: 'mailing_campaign_preview',
    description: 'El HTML final de la campaña, igual al que sale (con el pie y el link de baja), con datos de ejemplo en las variables (Ana García). Sirve para revisar el contenido antes de mandar una prueba con mailing_campaign_test.',
    inputSchema: { ...projectIdParam, campaignId: z.number().int() },
    request: ({ projectId, campaignId }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/mailing/campaigns/${campaignId}/preview`, body: {} }),
  },
  {
    name: 'mailing_image_upload',
    description: 'Sube una imagen para usar en una campaña y devuelve su `url` pública y permanente (para un bloque {type:"image", url}). PNG, JPG, GIF o WEBP hasta 5MB. Mandá exactamente UNA fuente: `contentBase64` (chica: el request no puede pasar de ~1MB) o `url` (imagen pública descargable). Las de la Nube del proyecto no sirven tal cual: sus links no son públicos.',
    inputSchema: {
      ...projectIdParam,
      name:          z.string().optional().describe('Nombre con extensión, ej. "banner.png"'),
      contentBase64: z.string().optional().describe('La imagen en base64'),
      url:           z.string().optional().describe('URL pública http(s) de la imagen a copiar'),
    },
    request: ({ projectId, ...body }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/mailing/images/direct`, body }),
  },
  {
    name: 'mailing_contacts_add',
    description: 'Suma contactos al proyecto (hasta 50 por llamada) SUSCRIPTOS directamente: entran a las próximas campañas de las bases que elijas. Cargalos solo si esas personas aceptaron recibir mails del cliente: el consentimiento queda registrado como declarado por el agente. Un email que ya existe completa los datos que faltan y se suma a las bases, pero conserva su estado (a quien se dio de baja, rebotó o marcó spam no se lo vuelve a suscribir: cuenta en `suppressed`). Devuelve el resumen: new, existing, suppressed, invalid.',
    inputSchema: {
      ...projectIdParam,
      contacts: z.array(z.object({
        email:     z.string(),
        firstName: z.string().optional(),
        lastName:  z.string().optional(),
        fields:    z.record(z.string()).optional().describe('Campos personalizados, para {{campo.x}}'),
      })).describe('1 a 50 contactos'),
      listIds: z.array(z.number().int()).optional().describe('Bases a las que se suman (de mailing_lists_list)'),
    },
    request: ({ projectId, contacts, listIds }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/mailing/contacts/batch`, body: { contacts, listIds } }),
  },
  {
    name: 'mailing_contact_unsubscribe',
    description: 'Da de baja a un contacto del proyecto (por email o id): no recibe más campañas de este cliente. Es el caso de alguien que responde "no me manden más". Dar de baja no se deshace desde acá: volver a suscribirse lo hace la persona desde un formulario.',
    inputSchema: {
      ...projectIdParam,
      email:     z.string().optional(),
      contactId: z.number().int().optional(),
      reason:    z.string().optional().describe('Por qué (queda registrado), ej. "Lo pidió respondiendo la campaña de noviembre"'),
    },
    request: ({ projectId, ...body }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/mailing/contacts/unsubscribe`, body }),
  },
  {
    name: 'mailing_contact_update',
    description: 'Corrige nombre, apellido y campos personalizados de un contacto (los que usan {{nombre}} y {{campo.x}}), y opcionalmente sus bases. `fields` REEMPLAZA todos los campos; `listIds` REEMPLAZA sus bases. El email y el estado no se cambian desde acá (para la baja está mailing_contact_unsubscribe).',
    inputSchema: {
      ...projectIdParam,
      contactId: z.number().int(),
      firstName: z.string().nullable().optional(),
      lastName:  z.string().nullable().optional(),
      fields:    z.record(z.string()).optional(),
      listIds:   z.array(z.number().int()).optional(),
    },
    request: ({ projectId, contactId, ...body }) => ({ method: 'PATCH', path: `/marketing/projects/${projectId}/mailing/contacts/${contactId}`, body }),
  },
  {
    name: 'mailing_list_create',
    description: 'Crea una base (segmento) vacía en el proyecto. Se llena con mailing_list_members (contactos que ya existen) o mailing_contacts_add (nuevos, con confirmación).',
    inputSchema: { ...projectIdParam, name: z.string(), description: z.string().optional() },
    request: ({ projectId, name, description }) => ({ method: 'POST', path: `/marketing/projects/${projectId}/mailing/lists`, body: { name, description } }),
  },
  {
    name: 'mailing_list_members',
    description: 'Suma o saca contactos que ya existen de una base, por id (de mailing_contacts_list o mailing_campaign_recipients). Sirve para segmentar, ej. "los que hicieron clic en la campaña de noviembre". No cambia el estado de nadie: un dado de baja en una base sigue sin recibir.',
    inputSchema: {
      ...projectIdParam,
      listId:     z.number().int(),
      action:     z.enum(['add', 'remove']),
      contactIds: z.array(z.number().int()).describe('Hasta 5000'),
    },
    request: ({ projectId, listId, action, contactIds }) => ({
      method: 'POST', path: `/marketing/projects/${projectId}/mailing/contacts/bulk`,
      body: { action: action === 'add' ? 'add-to-list' : 'remove-from-list', listId, contactIds },
    }),
  },

  // ── Briefs del proyecto (relevamiento del cliente, solo lectura) ─────────
  // Solo lectura a propósito: el PUT reemplaza TODAS las respuestas del brief
  // (descarta las claves que no vienen), así que una escritura parcial de un
  // agente borraría en silencio lo que cargó el equipo.
  {
    name: 'project_briefs_list',
    description: 'Lee los Briefs del proyecto: el relevamiento del cliente (marca, público, competencia, objetivos por servicio). Devuelve `briefs: [{ type, answers, updatedAt }]`. `type` es uno de memoria (notas libres del equipo sobre el cliente), marca (documento madre: qué hace la empresa, público, identidad, competencia), organico (RRSS), meta_ads, web, seo_sem, crm. `answers` es `{ claveDelCampo: respuesta }` con claves descriptivas (ej. `nombre_marca`, `publico_principal`, `competencia_directa`); solo vienen los campos respondidos. Si devuelve 403 la sección de Briefs está apagada para ese proyecto (se prende desde la ficha → Ajustes). Leelo antes de producir contenido, campañas o propuestas para un cliente.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/projects/${projectId}/briefs` }),
  },

  // ── Reuniones del proyecto (solo lectura) ───────────────────────────────
  // Solo lectura a propósito: `PATCH .../meetings/:mid` reemplaza las notas
  // enteras, y el equipo las edita en vivo durante la reunión — una escritura del
  // agente pisaría lo que alguien está tipeando. Manejar la reunión (iniciar,
  // finalizar) además ocupa el slot de tarea activa de cada participante.
  {
    name: 'project_meetings_list',
    description: 'Lee las Reuniones del proyecto (pestaña Reuniones de la ficha), de la más nueva a la más vieja: fecha, título, tipo (`internal` = del equipo, `client` = con el cliente), las notas que tomó el equipo (`notes`, HTML), el resumen automático de la grabación si la hubo (`aiSummary`), los asistentes, la duración y los to-dos acordados (con responsable, si están hechos y la tarea del dashboard vinculada). Por default las 10 más recientes; `total` dice cuántas hay y `skip` pagina. La transcripción completa de la grabación es larga: viene solo con `includeTranscript: true` (si existe, `hasTranscript` lo indica). Leelas para saber qué se habló y qué se acordó con un cliente antes de trabajar en su cuenta. Son las del proyecto, no las de EOS (esas se leen con eos_week_get).',
    inputSchema: {
      ...projectIdParam,
      limit: z.number().int().min(1).max(100).optional().describe('Cuántas reuniones traer (default 10, máx 100)'),
      skip: z.number().int().min(0).optional().describe('Cuántas saltear, para paginar (default 0)'),
      includeTranscript: z.boolean().optional().describe('true = incluye la transcripción completa de las reuniones grabadas (pesa mucho)'),
    },
    // `GET .../meetings` trae lo que necesita la pestaña: todos los miembros del
    // workspace (para el selector de responsable), avatares y la transcripción
    // entera. Se recorta acá y no en el endpoint para no cambiarle la respuesta al
    // frontend; los ids de responsable se resuelven a nombre con esos `members`.
    run: async ({ projectId, limit, skip, includeTranscript }, call) => {
      const res = await call('GET', `/projects/${projectId}/meetings`, { query: { take: limit ?? 10, skip } })
      if (res.status >= 400 || !Array.isArray(res.data?.meetings)) return res
      return { status: res.status, data: compactMeetings(res.data, { includeTranscript }) }
    },
  },

  // ── Situación de la cuenta (hojas acumulables por proyecto) ─────────────
  {
    name: 'project_situation_list',
    description: 'Lee la Situación de la cuenta de un proyecto: las hojas, de la más nueva a la más vieja. La primera (`isCurrent: true`) es la actual — la única editable; las anteriores son historial de solo lectura. `content` es HTML.',
    inputSchema: { ...projectIdParam },
    request: ({ projectId }) => ({ method: 'GET', path: `/projects/${projectId}/situation` }),
  },
  {
    name: 'project_situation_add',
    description: 'Agrega una hoja NUEVA a la Situación de la cuenta: pasa a ser la actual (la que se ve en el Resumen del proyecto) y la anterior queda en el historial. Usala para un estado nuevo de la cuenta; para corregir o completar la hoja actual usá project_situation_update. `content` en HTML simple (<h2>, <p>, <ul><li>, <strong>) o texto plano (se arma en párrafos); no puede estar vacío.',
    inputSchema: {
      ...projectIdParam,
      content: z.string().describe('Contenido de la hoja (HTML simple o texto plano). Un título se pone como <h2> al principio.'),
    },
    request: ({ projectId, content }) => ({ method: 'POST', path: `/projects/${projectId}/situation`, body: { content } }),
  },
  {
    name: 'project_situation_update',
    description: 'Reemplaza el contenido de la hoja ACTUAL de la Situación de la cuenta (no suma: mandá el texto completo — leelo antes con project_situation_list). La hoja la pueden estar escribiendo personas en ese momento (es colaborativa): leela justo antes de mandar, para no borrar lo que agregaron. Solo la hoja actual es editable: sobre una anterior devuelve 409.',
    inputSchema: {
      ...projectIdParam,
      entryId: z.number().int().describe('ID de la hoja actual (la de isCurrent: true en project_situation_list)'),
      content: z.string().describe('Contenido COMPLETO de la hoja (HTML simple o texto plano)'),
    },
    request: ({ projectId, entryId, content }) => ({ method: 'PATCH', path: `/projects/${projectId}/situation/${entryId}`, body: { content } }),
  },
  // ── EOS (Traction): requiere el módulo EOS y ser admin/owner ────────────
  // Lectura de los seis componentes. Escritura solo donde un agente aporta sin
  // decidir por las personas: Asuntos, To-Dos, Rocas, valores del Scorecard,
  // Procesos y agregar a las notas (L10 y nota mensual). Visión, Personas
  // (analizador, faltas, organigrama) y Evaluación quedan de solo lectura a
  // propósito — ver la sección "eos" de mcp/guide.js.
  {
    name: 'eos_vision_get',
    description: 'EOS → Visión (el V/TO): valores centrales (con descripción), propósito y nicho, meta a 10 años, estrategia de marketing (público, 3 diferenciales, proceso, garantía), imagen a 3 años y plan a 1 año (fecha, facturación, ganancia, metas). Es la estrategia de la empresa: leela antes de proponer Rocas, Asuntos o metas. Solo lectura por MCP.',
    inputSchema: {},
    request: () => ({ method: 'GET', path: '/eos' }),
  },
  {
    name: 'eos_people_get',
    description: 'EOS → Personas: el Analizador de Personas (cada miembro calificado +, +/- o - en cada valor central — `ratingsMap[userId][valor]` — y en GWC: Lo Entiende, Lo Quiere, Tiene la Capacidad), las faltas (strikes) de cada persona con su motivo, acuerdo y si siguen activas, y el organigrama de responsabilidades (asientos con responsable y funciones, `parentId` arma el árbol). Información sensible sobre personas: no la copies a tareas, comentarios ni nada que vea el resto del equipo o el cliente. Solo lectura por MCP.',
    inputSchema: {},
    request: () => ({ method: 'GET', path: '/eos/personas' }),
  },
  {
    name: 'eos_people_history',
    description: 'Evolución del People Score (qué porcentaje del equipo es "la persona correcta en el asiento correcto") mes a mes. Sin argumentos: los últimos 12 meses; con `year`, los 12 meses de ese año; con `month`, la tabla completa del Analizador tal como estaba capturada ese mes.',
    inputSchema: {
      year:  z.number().int().optional().describe('Año calendario (ej. 2026)'),
      month: z.string().optional().describe('YYYY-MM — detalle de un mes puntual'),
    },
    request: ({ year, month }) => month
      ? { method: 'GET', path: `/eos/personas/history/${encodeURIComponent(month)}` }
      : { method: 'GET', path: '/eos/personas/history', query: { year } },
  },
  {
    name: 'eos_scorecard_get',
    description: 'EOS → Datos (Scorecard): las métricas semanales y mensuales con responsable, meta (`goal`, con `lowerIsBetter` si menor es mejor) y sus valores del año pedido en `values` ({ "YYYY-Www" | "YYYY-MM": valor }). Las métricas con `autoKey` son AUTOMÁTICAS: el sistema las calcula (tardanzas, ocupación, tareas completadas, proyectos nuevos/perdidos, etc.) y cada valor trae su `top3`; las mensuales se llenan a mes vencido, así que el mes en curso viene vacío. Las demás son manuales: las carga el equipo (o vos con eos_scorecard_entry_set). Las métricas archivadas no vienen.',
    inputSchema: {
      year: z.number().int().optional().describe('Año de los valores (default: el actual)'),
    },
    run: async ({ year }, call) => {
      const y = year || Number(todayString(DEFAULT_TZ).slice(0, 4))
      const base = await call('GET', '/eos/scorecard')
      if (base.status >= 400) return base
      const auto = await call('GET', '/eos/scorecard/auto', { query: { year: y } })
      const autoData = auto.status < 400 ? (auto.data?.data || {}) : {}
      const inYear = obj => Object.fromEntries(Object.entries(obj || {}).filter(([p]) => p.startsWith(`${y}-`)))
      const { members = [], metrics = [], entriesMap = {} } = base.data || {}
      return {
        status: 200,
        data: {
          year: y,
          members: members.map(m => ({ id: m.id, name: m.name, role: m.role })),
          metrics: metrics.filter(m => !m.archivedAt).map(({ archivedAt, ...m }) => ({ ...m, values: m.autoKey ? inYear(autoData[m.autoKey]) : inYear(entriesMap[m.id]) })),
          ...(auto.status >= 400 ? { warning: `No se pudieron calcular las métricas automáticas (error ${auto.status}): vienen sin valores.` } : {}),
        },
      }
    },
  },
  {
    name: 'eos_scorecard_note_get',
    description: 'Lee la nota de un mes del Scorecard (EOS → Datos → Notas): el análisis que el equipo escribe sobre los números de ese mes. Devuelve HTML (vacío si nadie escribió).',
    inputSchema: { period: z.string().describe('YYYY-MM') },
    request: ({ period }) => ({ method: 'GET', path: `/eos/scorecard/notes/${encodeURIComponent(period)}` }),
  },
  {
    name: 'eos_issues_list',
    description: 'EOS → Asuntos (lista IDS: Identificar, Discutir, Solucionar). Cada asunto tiene título, descripción, responsable (`ownerId`), tipo (`weekly` = de la L10, `quarterly` = para la reunión trimestral), prioridad, estado y notas de la resolución. Por default solo los abiertos. `members` trae los ids y nombres para resolver responsables.',
    inputSchema: {
      status: z.enum(['open', 'solved', 'all']).optional().describe('Default "open"'),
      type:   z.enum(['weekly', 'quarterly']).optional(),
    },
    run: async ({ status = 'open', type }, call) => {
      const res = await call('GET', '/eos/issues')
      if (res.status >= 400) return res
      const issues = (res.data?.issues || [])
        .filter(i => status === 'all' || i.status === status)
        .filter(i => !type || i.type === type)
      return { status: 200, data: { members: (res.data?.members || []).map(m => ({ id: m.id, name: m.name })), issues } }
    },
  },
  {
    name: 'eos_issue_create',
    description: 'Agrega un asunto a la lista IDS de EOS (algo a discutir y resolver en la L10 o en la trimestral). Antes de crear, revisá eos_issues_list: si ya hay uno abierto sobre lo mismo, sumá contexto a ese con eos_issue_update. El título es el problema en una frase; el contexto va en `description`.',
    inputSchema: {
      title:       z.string().describe('El asunto en una frase'),
      description: z.string().optional().describe('Contexto: datos, ejemplos, qué se probó'),
      type:        z.enum(['weekly', 'quarterly']).optional().describe('Default "weekly" (L10)'),
      priority:    z.enum(['high', 'medium', 'low']).optional().describe('Default "medium"'),
      ownerId:     z.number().int().optional().describe('Responsable (id de members)'),
    },
    request: body => ({ method: 'POST', path: '/eos/issues', body }),
  },
  {
    name: 'eos_issue_update',
    description: 'Edita un asunto de EOS: texto, prioridad, tipo, responsable, notas de la discusión y estado. Marcarlo `solved` lo da por resuelto (dejá en `notes` qué se decidió); `open` lo reabre. `description` y `notes` reemplazan el texto entero: leelo antes y mandá todo.',
    inputSchema: {
      issueId:     z.number().int(),
      title:       z.string().optional(),
      description: z.string().optional(),
      notes:       z.string().optional().describe('Lo discutido / la solución acordada'),
      type:        z.enum(['weekly', 'quarterly']).optional(),
      priority:    z.enum(['high', 'medium', 'low']).optional(),
      status:      z.enum(['open', 'solved']).optional(),
      ownerId:     z.number().int().nullable().optional().describe('null = sin responsable'),
    },
    request: ({ issueId, ...body }) => ({ method: 'PATCH', path: `/eos/issues/${issueId}`, body }),
  },
  {
    name: 'eos_rocks_list',
    description: 'EOS → Tracción → Rocas: las prioridades del trimestre (título, descripción, responsable, estado `not_started`/`on_track`/`off_track`/`complete`). `description` es un solo texto en HTML con qué incluye la roca y las notas de avance del trimestre. Por default el trimestre actual.',
    inputSchema: { quarter: z.string().optional().describe('YYYY-Q1..Q4 (default: el actual)') },
    request: ({ quarter }) => ({ method: 'GET', path: '/eos/traction/rocks', query: { quarter: quarter || currentQuarter() } }),
  },
  {
    name: 'eos_rock_create',
    description: 'Crea una Roca (prioridad trimestral) de EOS. Las Rocas las define el equipo de liderazgo en la reunión trimestral: creala solo si el usuario te lo pidió. Una Roca es un resultado medible al cierre del trimestre ("Lanzar el servicio de SEO con 3 clientes"), no una tarea.',
    inputSchema: {
      title:       z.string(),
      quarter:     z.string().optional().describe('YYYY-Q1..Q4 (default: el actual)'),
      ownerId:     z.number().int().optional().describe('Responsable (id de members en eos_rocks_list)'),
      description: z.string().optional().describe('Qué incluye la roca / qué significa "terminada" (HTML o texto plano)'),
    },
    request: ({ quarter, ...body }) => ({ method: 'POST', path: '/eos/traction/rocks', body: { ...body, quarter: quarter || currentQuarter() } }),
  },
  {
    name: 'eos_rock_update',
    description: 'Actualiza una Roca: estado (`on_track`/`off_track`/`complete`/`not_started`), texto o responsable. `description` es UN solo texto (qué incluye la roca + notas de avance) y se reemplaza entero: leelo antes con eos_rocks_list y mandá todo, con el avance nuevo agregado al final.',
    inputSchema: {
      rockId:      z.number().int(),
      status:      z.enum(['not_started', 'on_track', 'off_track', 'complete']).optional(),
      title:       z.string().optional(),
      description: z.string().optional().describe('Texto completo de la roca (HTML o texto plano): qué incluye + avances, bloqueos, próximos pasos'),
      ownerId:     z.number().int().nullable().optional().describe('null = sin responsable'),
    },
    request: ({ rockId, ...body }) => ({ method: 'PATCH', path: `/eos/traction/rocks/${rockId}`, body }),
  },
  {
    name: 'eos_week_get',
    description: 'EOS → Tracción, una semana: los To-Dos de la L10 (compromisos de 7 días, con responsable, si están hechos y la tarea del dashboard vinculada) y la reunión de esa semana (tipo, fecha, participantes, si se inició/terminó, duración y las notas en HTML). Por default la semana actual. `meetingProjectId` es el proyecto donde van las tareas de EOS.',
    inputSchema: { week: z.string().optional().describe('YYYY-Www, semana ISO (default: la actual)') },
    request: ({ week }) => ({ method: 'GET', path: '/eos/traction/week', query: { week: week || currentIsoWeek() } }),
  },
  {
    name: 'eos_meetings_special_list',
    description: 'Lista las reuniones trimestrales y anuales de EOS (las semanales L10 se leen por semana con eos_week_get), de la más nueva a la más vieja, con sus notas.',
    inputSchema: { type: z.enum(['quarterly', 'annual']).optional() },
    request: ({ type }) => ({ method: 'GET', path: '/eos/traction/meetings/special', query: { type } }),
  },
  {
    name: 'eos_meeting_notes_append',
    description: 'AGREGA texto al final de las notas de la reunión de una semana (L10, o la trimestral/anual de esa semana): el acta, las decisiones, los compromisos. No reemplaza ni borra lo que hay — las notas las edita el equipo en vivo, y lo que agregás aparece al instante en la pantalla de quien las tenga abiertas. Queda firmado con tu nombre y la hora. `content` en HTML simple (<h3>, <p>, <ul><li>, <strong>) o texto plano. Para corregir algo ya escrito, pedile a la persona que lo edite en la app.',
    inputSchema: {
      content: z.string().describe('Lo que se agrega (HTML simple o texto plano)'),
      week:    z.string().optional().describe('YYYY-Www (default: la semana actual)'),
    },
    request: ({ week, content }) => ({ method: 'POST', path: `/eos/traction/meetings/${encodeURIComponent(week || currentIsoWeek())}/notes`, body: { content } }),
  },
  {
    name: 'eos_todo_create',
    description: 'Agrega un To-Do de la L10: un compromiso de 7 días con responsable. Por default en la semana actual. Si además tiene que aparecer en el dashboard del responsable, después usá eos_todo_send_to_dashboard.',
    inputSchema: {
      title:   z.string(),
      ownerId: z.number().int().optional().describe('Responsable (id de members en eos_week_get)'),
      week:    z.string().optional().describe('YYYY-Www (default: la actual)'),
    },
    request: ({ week, ...body }) => ({ method: 'POST', path: '/eos/traction/todos', body: { ...body, week: week || currentIsoWeek() } }),
  },
  {
    name: 'eos_todo_update',
    description: 'Edita un To-Do de la L10: tildarlo (`done: true`) o destildarlo, cambiar el texto o el responsable. Si está vinculado a una tarea del dashboard, completar esa tarea ya lo tilda solo.',
    inputSchema: {
      todoId:  z.number().int(),
      done:    z.boolean().optional(),
      title:   z.string().optional(),
      ownerId: z.number().int().nullable().optional().describe('null = sin responsable'),
    },
    request: ({ todoId, ...body }) => ({ method: 'PATCH', path: `/eos/traction/todos/${todoId}`, body }),
  },
  {
    name: 'eos_todo_send_to_dashboard',
    description: 'Convierte un To-Do de la L10 en una tarea del dashboard de su responsable (le llega un aviso) y los vincula: cuando completa la tarea, el To-Do se tilda solo. El To-Do tiene que tener responsable y no estar ya vinculado (409). Sin `projectId` usa el proyecto de EOS configurado (400 NO_MEETING_PROJECT si no hay). Opcional: futura (`scheduledFor`) o recurrente (`recurrence`), excluyentes.',
    inputSchema: {
      todoId:       z.number().int(),
      projectId:    z.number().int().optional().describe('Default: el proyecto de EOS (meetingProjectId de eos_week_get)'),
      scheduledFor: z.string().optional().describe('YYYY-MM-DD — la tarea aparece recién ese día'),
      recurrence: z.object({
        frequency:  z.enum(['daily', 'weekly', 'monthly', 'annual']),
        weekdays:   z.array(z.number().int().min(0).max(6)).optional().describe('Solo weekly: 0=domingo..6=sábado'),
        dayOfMonth: z.number().int().min(1).max(31).optional().describe('Solo monthly/annual'),
        month:      z.number().int().min(1).max(12).optional().describe('Solo annual'),
        endDate:    z.string().optional().describe('YYYY-MM-DD'),
      }).optional(),
    },
    request: ({ todoId, ...body }) => ({ method: 'POST', path: `/eos/traction/todos/${todoId}/send-to-dashboard`, body }),
  },
  {
    name: 'eos_scorecard_entry_set',
    description: 'Carga (o corrige) el valor de una métrica MANUAL del Scorecard para un período: semana ISO ("YYYY-Www") si la métrica es `weekly`, mes ("YYYY-MM") si es `monthly`. `value: null` borra el valor. Las métricas con `autoKey` las calcula el sistema y no se cargan (400). Cargá solo números que salgan de un dato real (una tool, un informe, lo que te pasó la persona), nunca estimados.',
    inputSchema: {
      metricId: z.number().int().describe('id de la métrica (eos_scorecard_get)'),
      period:   z.string().describe('YYYY-Www (semanal) o YYYY-MM (mensual)'),
      value:    z.number().nullable().describe('El valor; null = borrarlo'),
    },
    request: ({ metricId, period, value }) => ({ method: 'PUT', path: `/eos/scorecard/${metricId}/entries/${encodeURIComponent(period)}`, body: { value } }),
  },
  {
    name: 'eos_scorecard_note_append',
    description: 'AGREGA texto al final de la nota de un mes del Scorecard (el análisis de los números de ese mes). No reemplaza ni borra lo que hay: la nota la edita el equipo en vivo. Queda firmado con tu nombre y la hora. `content` en HTML simple o texto plano.',
    inputSchema: {
      period:  z.string().describe('YYYY-MM'),
      content: z.string().describe('Lo que se agrega (HTML simple o texto plano)'),
    },
    request: ({ period, content }) => ({ method: 'POST', path: `/eos/scorecard/notes/${encodeURIComponent(period)}`, body: { content } }),
  },
  {
    name: 'eos_processes_list',
    description: 'EOS → Procesos: los procesos documentados de la empresa, cada uno con su rol responsable (`ownerRole`, el nombre de un rol de equipo — `roles` trae los disponibles), estado (`not_started`, `documented` = escrito, `followed` = el equipo lo sigue), descripción y pasos en orden.',
    inputSchema: {},
    request: () => ({ method: 'GET', path: '/eos/processes' }),
  },
  {
    name: 'eos_process_create',
    description: 'Crea un proceso nuevo en EOS → Procesos. Revisá antes eos_processes_list para no duplicar uno que ya existe con otro nombre. Los pasos se agregan después con eos_process_step_add.',
    inputSchema: {
      name:        z.string(),
      ownerRole:   z.string().optional().describe('`name` de un rol de equipo (de `roles` en eos_processes_list)'),
      description: z.string().optional().describe('Para qué sirve y cuándo se usa'),
    },
    request: body => ({ method: 'POST', path: '/eos/processes', body }),
  },
  {
    name: 'eos_process_update',
    description: 'Edita un proceso: nombre, rol responsable, descripción (reemplaza el texto entero) o estado (`not_started` / `documented` / `followed`). Pasalo a `documented` cuando tenga todos sus pasos escritos; `followed` es un juicio del equipo, no lo marques vos sin que te lo digan.',
    inputSchema: {
      processId:   z.number().int(),
      name:        z.string().optional(),
      ownerRole:   z.string().nullable().optional().describe('null = sin rol responsable'),
      description: z.string().optional(),
      status:      z.enum(['not_started', 'documented', 'followed']).optional(),
    },
    request: ({ processId, ...body }) => ({ method: 'PATCH', path: `/eos/processes/${processId}`, body }),
  },
  {
    name: 'eos_process_step_add',
    description: 'Agrega un paso al final de un proceso. Un paso por llamada, en orden: título corto y accionable, el detalle (herramientas, criterios, plantillas) en `description`.',
    inputSchema: {
      processId:   z.number().int(),
      title:       z.string(),
      description: z.string().optional(),
    },
    request: ({ processId, ...body }) => ({ method: 'POST', path: `/eos/processes/${processId}/steps`, body }),
  },
  {
    name: 'eos_process_step_update',
    description: 'Edita un paso de un proceso: título, descripción (reemplaza el texto entero) o posición (`order`, desde 0).',
    inputSchema: {
      processId:   z.number().int(),
      stepId:      z.number().int(),
      title:       z.string().optional(),
      description: z.string().optional(),
      order:       z.number().int().min(0).optional(),
    },
    request: ({ processId, stepId, ...body }) => ({ method: 'PATCH', path: `/eos/processes/${processId}/steps/${stepId}`, body }),
  },
  {
    name: 'eos_assessment_get',
    description: 'EOS → Evaluación organizacional: la ronda abierta (quiénes de los admins ya respondieron) y el historial de rondas cerradas con el resultado promediado por componente de EOS y el análisis. `currentRound.myAnswers` son las respuestas de la persona dueña del token. Solo lectura: responder la evaluación es una opinión personal de cada admin.',
    inputSchema: {},
    request: () => ({ method: 'GET', path: '/eos/assessment' }),
  },

  // ── Finanzas (solo lectura): en su propio archivo ───────────────────────
  ...financeTools,
]

module.exports = { tools, shapeResult, compactTask, compactMeetings, waPath, botConfigBody }
