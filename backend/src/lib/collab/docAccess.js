// Autorización por documento colaborativo, invocada desde el hook `onAuthenticate`
// de Hocuspocus (ver hocuspocusServer.js). Reutiliza — sin reimplementar — las
// mismas funciones de permiso que ya usa cada endpoint HTTP equivalente, para que
// una regla que cambie ahí se propague acá solo.
const prisma = require('../prisma')
const { verifyToken } = require('../jwt')
const { sessionRevoked } = require('../sessionFreshness')
const { canWrite } = require('../projectAccess')
const { hasModuleAccess } = require('../moduleAccess')
const { isFlagEnabledForWorkspace } = require('../featureFlags')
const { parseDocKey, scopedKey } = require('./docKeys')
const { latestEntry } = require('../situationSheets')

// Mismo chequeo que hace `requireFeatureFlag(key)` en featureFlags.js (super
// admins siempre pasan el flag, todos los demás necesitan el grant de SuperAdmin
// sin opt-out del workspace) — reimplementado acá porque ese helper es un
// middleware Express (req/res/next), no una función que este hook pueda llamar.
async function assertFeatureFlag(key, workspace, isSuperAdmin) {
  if (isSuperAdmin) return
  const flag = await prisma.featureFlag.findUnique({ where: { key } })
  const disabledKeys = JSON.parse(workspace.disabledFeatureKeys ?? '[]')
  if (!isFlagEnabledForWorkspace(flag, workspace.id, disabledKeys)) {
    throw new Error(`Módulo '${key}' no habilitado para este workspace`)
  }
}

// Lanza si el token es inválido o el usuario no tiene permiso sobre `docKey`.
// Devuelve el contexto que Hocuspocus guarda para el resto de los hooks de esta
// conexión (onLoadDocument/onStoreDocument no vuelven a resolver permisos).
async function resolveDocAccess(docKey, token) {
  const decoded = verifyToken(token) // lanza si el JWT es inválido/expirado
  if (await sessionRevoked(decoded)) throw new Error('Sesión vencida')
  const parsed = parseDocKey(docKey)
  if (!parsed) throw new Error('Documento desconocido')

  const { userId, workspaceId, isSuperAdmin, name } = decoded
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    omit: { logoData: true, bannerData: true },
  })
  if (!workspace) throw new Error('Workspace no encontrado')

  // La membresía se lee fresca de la DB — mismo criterio que `resolveWorkspace`
  // para las requests HTTP. NO se usa el `role`/`teamRole` del JWT: queda
  // congelado hasta 12h desde el login, así que alguien ascendido a admin (o con
  // un rol de equipo nuevo) veía la página por HTTP pero el editor colaborativo
  // lo rechazaba ("Sin acceso a este documento").
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
  })
  if (!member || !member.active) throw new Error('No sos miembro de este workspace')
  const { role } = member

  // `req` mínimo para reusar canWrite/hasModuleAccess tal cual los usan los
  // controllers HTTP.
  const req = {
    workspace,
    workspaceMember: member,
    user: { userId, isSuperAdmin },
  }

  if (parsed.kind === 'meeting') {
    const id = Number(parsed.rawId)
    const meeting = id && await prisma.projectMeeting.findFirst({
      where: { id, workspaceId },
      select: { projectId: true },
    })
    if (!meeting) throw new Error('Reunión no encontrada')
    if (!(await canWrite(req, meeting.projectId))) throw new Error('Sin acceso a esta reunión')
    return { userId, workspaceId, name }
  }

  // Situación de la cuenta: mismo criterio que projectSituation.controller.js —
  // cualquier miembro del workspace la edita (salvo proyecto privado: equipo o
  // admin), con la sección prendida, y solo la hoja ACTUAL: las anteriores son
  // historial de solo lectura. Cuando se crea una hoja nueva, el controller corta
  // las conexiones de la anterior y al reconectar rebotan acá.
  if (parsed.kind === 'situation') {
    const id = Number(parsed.rawId)
    const entry = id && await prisma.projectSituationEntry.findFirst({
      where: { id, project: { workspaceId } },
      select: { projectId: true, project: { select: { isPrivate: true, situationEnabled: true } } },
    })
    if (!entry) throw new Error('Hoja no encontrada')
    if (entry.project.situationEnabled === false) throw new Error('La sección de Situación está deshabilitada')
    if (entry.project.isPrivate && !(await canWrite(req, entry.projectId))) {
      throw new Error('Este proyecto es privado: no formás parte del equipo')
    }
    const latest = await latestEntry(entry.projectId)
    if (latest?.id !== id) throw new Error('Esta hoja ya no es la actual: las anteriores son de solo lectura')
    return { userId, workspaceId, name }
  }

  if (parsed.kind === 'lead') {
    const id = Number(parsed.rawId)
    const lead = id && await prisma.lead.findFirst({ where: { id, workspaceId }, select: { id: true } })
    if (!lead) throw new Error('Lead no encontrado')
    if (!hasModuleAccess(req, 'ventas')) throw new Error('Sin acceso al módulo de Ventas')
    await assertFeatureFlag('ventas', workspace, isSuperAdmin)
    return { userId, workspaceId, name }
  }

  // Los docs de EOS llevan el workspace en el nombre (ver docKeys.js): uno de
  // otro workspace, o con el formato viejo sin workspace, se rechaza antes de
  // cargar nada.
  if ((parsed.kind === 'eosMeeting' || parsed.kind === 'scorecardNote') && !scopedKey(parsed.rawId, workspaceId)) {
    throw new Error('Documento de otro workspace')
  }

  if (parsed.kind === 'eosMeeting') {
    await assertFeatureFlag('eos', workspace, isSuperAdmin)
    if (role !== 'admin' && role !== 'owner') throw new Error('Se requieren permisos de administrador')
    return { userId, workspaceId, name }
  }

  if (parsed.kind === 'scorecardNote') {
    if (!/^\d{4}-\d{2}$/.test(scopedKey(parsed.rawId, workspaceId))) throw new Error('Período inválido')
    await assertFeatureFlag('eos', workspace, isSuperAdmin)
    if (role !== 'admin' && role !== 'owner') throw new Error('Se requieren permisos de administrador')
    return { userId, workspaceId, name }
  }

  throw new Error('Tipo de documento desconocido')
}

module.exports = { resolveDocAccess }
