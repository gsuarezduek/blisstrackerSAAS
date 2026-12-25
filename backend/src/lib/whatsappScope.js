const prisma = require('./prisma')

// Ámbitos de WhatsApp: un solo motor (webhook, proveedor, bot, controllers) que
// atiende a Ventas (`projectId` null, el número de la agencia, atado al CRM) o a
// un proyecto (su propio número y su propio bot). Este archivo es el criterio
// único de "qué es de qué ámbito": nada de `findFirst({ workspaceId })` para
// encontrar "la" cuenta, que con varios números devuelve una cualquiera.
//
//  - Cuenta: `WhatsappAccount.projectId`. Un solo número activo por ámbito; los
//    desconectados (`status: 'disconnected'`) quedan con sus conversaciones.
//  - Conversación: es del ámbito de su cuenta (`account.projectId`), aunque esa
//    cuenta ya esté desconectada.
//  - Bot (config, documentos, escalamientos): por ámbito, no por cuenta — se
//    entrena y se prueba antes de conectar el número.
//
// Lo que solo existe en Ventas (contactos, leads, automatizaciones, link de
// seguimiento, catálogo de servicios en el prompt) va detrás de `isSalesScope`.

const DISCONNECTED = 'disconnected'

function isSalesScope(projectId) {
  return projectId == null
}

function normalizeProjectId(projectId) {
  return projectId == null ? null : Number(projectId)
}

/** El número activo del ámbito, o null. */
function activeAccount(workspaceId, projectId = null, args = {}) {
  return prisma.whatsappAccount.findFirst({
    where: { workspaceId, projectId: normalizeProjectId(projectId), status: { not: DISCONNECTED } },
    orderBy: { connectedAt: 'desc' },
    ...args,
  })
}

/** `where` de las conversaciones del ámbito (de cualquier número suyo, activo o no). */
function conversationScopeWhere(workspaceId, projectId = null) {
  return { workspaceId, account: { projectId: normalizeProjectId(projectId) } }
}

/** `where` de lo del bot del ámbito (config, documentos, escalamientos). */
function botScopeWhere(workspaceId, projectId = null) {
  return { workspaceId, projectId: normalizeProjectId(projectId) }
}

/** La config del bot del ámbito, o null. */
function findBotConfig(workspaceId, projectId = null, args = {}) {
  return prisma.whatsappBotConfig.findFirst({ where: botScopeWhere(workspaceId, projectId), ...args })
}

/**
 * Crea o actualiza la config del bot del ámbito. No hay clave única de Prisma
 * para (workspaceId, projectId null) — la de Ventas la garantiza un índice
 * parcial —, así que es buscar y escribir; si dos pedidos crean a la vez, el
 * índice frena al segundo (P2002) y ese actualiza.
 */
async function upsertBotConfig(workspaceId, projectId, data) {
  const where = botScopeWhere(workspaceId, projectId)
  const existing = await prisma.whatsappBotConfig.findFirst({ where, select: { id: true } })
  if (existing) return prisma.whatsappBotConfig.update({ where: { id: existing.id }, data })
  try {
    return await prisma.whatsappBotConfig.create({ data: { ...where, ...data } })
  } catch (err) {
    if (err.code !== 'P2002') throw err
    const winner = await prisma.whatsappBotConfig.findFirst({ where, select: { id: true } })
    if (!winner) throw err
    return prisma.whatsappBotConfig.update({ where: { id: winner.id }, data })
  }
}

/**
 * La cuenta por la que se le responde a una conversación: la SUYA (no "la del
 * workspace"), y solo si sigue conectada y puede mandar. Devuelve
 * `{ account }` o `{ error: { status, body } }` listo para responder.
 */
async function sendingAccountFor(conversation) {
  const account = await prisma.whatsappAccount.findUnique({ where: { id: conversation.accountId } })
  if (!account) {
    return { error: { status: 400, body: { error: 'No hay ninguna cuenta de WhatsApp conectada', code: 'WHATSAPP_NOT_CONNECTED' } } }
  }
  if (account.status === DISCONNECTED) {
    return { error: { status: 400, body: { error: 'El número de esta conversación está desconectado: no se le puede responder desde acá.', code: 'WHATSAPP_ACCOUNT_DISCONNECTED' } } }
  }
  if (!account.pluginId) {
    return { error: { status: 400, body: { error: 'A la cuenta le falta el Plugin ID — completalo desde "Editar" antes de responder.', code: 'WHATSAPP_MISSING_PLUGIN_ID' } } }
  }
  return { account }
}

/**
 * Quién recibe los avisos de un ámbito. Ventas: los miembros activos con acceso
 * a Ventas. Proyecto: su equipo (ProjectMember) activo en el workspace y con
 * acceso al módulo `whatsapp_proyectos`; si nadie del equipo lo tiene, los
 * admins (un chat de un cliente nunca queda sin nadie que se entere).
 * Require perezoso: whatsappNotify.service usa este archivo.
 */
async function scopeRecipientIds(workspaceId, projectId = null) {
  if (isSalesScope(projectId)) {
    const { salesRecipientIds } = require('../services/whatsappNotify.service')
    return salesRecipientIds(workspaceId)
  }
  const { memberHasModuleAccess } = require('./moduleAccess')
  const [workspace, team, members] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { moduleAccess: true } }),
    prisma.projectMember.findMany({ where: { projectId: Number(projectId) }, select: { userId: true } }),
    prisma.workspaceMember.findMany({
      where: { workspaceId, active: true },
      select: { userId: true, role: true, teamRole: true, extraTeamRoles: true },
    }),
  ])
  const teamIds = new Set(team.map(m => m.userId))
  const fromTeam = members.filter(m => teamIds.has(m.userId) && memberHasModuleAccess(workspace, m, PROJECT_WHATSAPP_MODULE))
  if (fromTeam.length > 0) return fromTeam.map(m => m.userId)
  return members.filter(m => m.role === 'admin' || m.role === 'owner').map(m => m.userId)
}

// Clave del módulo de WhatsApp por proyecto: el feature flag y el acceso por rol
// (lib/moduleAccess.js) se llaman igual. La sección del proyecto es `whatsapp`
// (lib/projectModules.js).
const PROJECT_WHATSAPP_MODULE = 'whatsapp_proyectos'

/**
 * ¿El ámbito puede gastar (bot, crons)? Ventas: siempre (su flag lo controla
 * el router y el webhook). Proyecto: el workspace tiene el flag
 * `whatsapp_proyectos` y el proyecto la sección prendida. Un proyecto apagado o
 * un workspace sin flag no gasta IA. `cache` (Map) evita releer en un cron.
 */
async function isScopeActive(workspaceId, projectId = null, cache = null) {
  if (isSalesScope(projectId)) return true
  const key = `${workspaceId}:${projectId}`
  if (cache?.has(key)) return cache.get(key)
  const { isFlagEnabledForWorkspace } = require('./featureFlags')
  const { isProjectModuleEnabled } = require('./projectModules')
  const [flag, workspace, project] = await Promise.all([
    prisma.featureFlag.findUnique({ where: { key: PROJECT_WHATSAPP_MODULE } }),
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { disabledFeatureKeys: true } }),
    prisma.project.findFirst({ where: { id: Number(projectId), workspaceId }, select: { whatsappEnabled: true } }),
  ])
  let disabled = []
  try { disabled = JSON.parse(workspace?.disabledFeatureKeys || '[]') } catch { disabled = [] }
  const active = !!project && isFlagEnabledForWorkspace(flag, workspaceId, disabled) && isProjectModuleEnabled(project, 'whatsapp')
  cache?.set(key, active)
  return active
}

module.exports = {
  DISCONNECTED,
  isSalesScope, normalizeProjectId,
  activeAccount, conversationScopeWhere, botScopeWhere,
  findBotConfig, upsertBotConfig, sendingAccountFor, scopeRecipientIds,
  PROJECT_WHATSAPP_MODULE, isScopeActive,
}
