const axios  = require('axios')
const prisma = require('../lib/prisma')
const { decrypt } = require('../lib/encryption')

// ─── Soltar una conexión de Google sin romper las demás ─────────────────────
//
// Todas las integraciones de Google (GA4, Search Console, Ads, YouTube) y el
// Calendar personal usan el MISMO cliente OAuth. Google guarda un solo permiso por
// cuenta de Google + cliente, así que revocar cualquier token de esa cuenta corta
// el acceso en TODOS lados: antes, desconectar el GA4 de un proyecto dejaba sin
// acceso al YouTube de otro proyecto y al Calendar de esa misma persona.
//
// Regla: se revoca en Google solo cuando se suelta la ÚLTIMA conexión de esa
// cuenta, contando todos los workspaces (el permiso es por usuario de Google, no
// por workspace). Si no se puede saber de qué cuenta es (integraciones viejas sin
// accountId ni email), no se revoca: no hay forma de saber si se usa en otro lado.
//
// `releaseGoogleConnections` es la única función que usan los disconnect y los
// borrados (proyecto, workspace, baja de miembro, conexión caída hace 30 días).

const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'
const REVOKE_TIMEOUT_MS = 8000

// Tipos de ProjectIntegration que guardan un token de Google (el resto guarda
// secretos de otros proveedores en ese mismo campo: nunca se mandan a Google).
const GOOGLE_INTEGRATION_TYPES = ['google_analytics', 'google_search_console', 'google_ads', 'google_youtube']

const TYPE_LABEL = {
  google_analytics:      'Google Analytics',
  google_search_console: 'Search Console',
  google_ads:            'Google Ads',
  google_youtube:        'YouTube',
}

/**
 * Revoca un token en Google. Con el refresh token se revoca el permiso entero.
 * Nunca lanza: el borrado local no puede depender de que Google conteste.
 * 400 `invalid_token` = ya estaba revocado (o vencido) → cuenta como hecho.
 * @returns {Promise<{ ok: boolean, alreadyRevoked?: boolean }>}
 */
async function revokeGoogleToken(token) {
  if (!token) return { ok: false }
  try {
    await axios.post(REVOKE_URL, new URLSearchParams({ token }).toString(), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: REVOKE_TIMEOUT_MS,
    })
    return { ok: true }
  } catch (err) {
    const status = err.response?.status
    const code   = err.response?.data?.error
    if (status === 400 && code === 'invalid_token') return { ok: true, alreadyRevoked: true }
    // Sin el token en el log.
    console.warn(`[GoogleRevoke] No se pudo revocar en Google (${status || err.code || err.message}${code ? ` ${code}` : ''})`)
    return { ok: false }
  }
}

// Clave de la cuenta de Google de una fila: el `sub` si lo hay, si no el email.
function accountKey(row) {
  if (row.accountId) return `id:${row.accountId}`
  if (row.accountEmail) return `email:${row.accountEmail.toLowerCase()}`
  return null
}

// Filas de la misma cuenta. Con `sub` conocido, también cuentan las filas viejas
// (sin `sub`) con el mismo email: es preferible no revocar de más.
function accountWhere({ accountId, accountEmail }) {
  const or = []
  if (accountId) or.push({ accountId })
  if (accountEmail) or.push({ accountId: null, accountEmail: { equals: accountEmail, mode: 'insensitive' } })
  if (accountId && accountEmail) or.push({ accountEmail: { equals: accountEmail, mode: 'insensitive' } })
  return or.length ? { OR: or } : null
}

/**
 * Dónde más está conectada esta cuenta de Google, sin contar las filas excluidas.
 * Incluye conexiones caídas (`expired`/`missing_scope`): comparten el mismo
 * permiso en Google, y revocarlo les sacaría la posibilidad de volver solas.
 */
async function listGoogleUses(db, account, { excludeIntegrationIds = [], excludeCalendarIds = [] } = {}) {
  const where = accountWhere(account)
  if (!where) return null
  const [integrations, calendars] = await Promise.all([
    db.projectIntegration.findMany({
      where: { ...where, type: { in: GOOGLE_INTEGRATION_TYPES }, id: { notIn: excludeIntegrationIds } },
      select: { id: true, type: true, workspaceId: true, projectId: true, project: { select: { name: true } } },
    }),
    db.googleCalendarConnection.findMany({
      where: { ...where, id: { notIn: excludeCalendarIds } },
      select: { id: true, userId: true, workspaceId: true, user: { select: { name: true } } },
    }),
  ])
  return { integrations, calendars }
}

/**
 * Lista legible de dónde sigue conectada la cuenta, para el confirm y el toast.
 * Lo de OTROS workspaces va como un número: los nombres de proyectos o personas de
 * otra agencia no se le muestran a nadie de esta.
 */
function describeUses(uses, viewer) {
  if (!uses) return []
  const out = []
  let elsewhere = 0
  for (const i of uses.integrations) {
    if (i.workspaceId !== viewer.workspaceId) { elsewhere++; continue }
    out.push(`${TYPE_LABEL[i.type] || i.type} de ${i.project?.name || 'otro proyecto'}`)
  }
  for (const c of uses.calendars) {
    if (c.workspaceId !== viewer.workspaceId) { elsewhere++; continue }
    out.push(c.userId === viewer.userId ? 'tu Google Calendar' : `el Google Calendar de ${c.user?.name || 'otra persona'}`)
  }
  if (elsewhere) out.push(elsewhere === 1 ? '1 conexión en otro espacio de trabajo' : `${elsewhere} conexiones en otros espacios de trabajo`)
  return out
}

/**
 * Para mostrar ANTES de desconectar: dónde más sigue conectada la cuenta de esta
 * fila. `[]` = es la última (desconectar le saca el acceso a BlissTracker en Google).
 */
async function previewRelease({ integrationId = null, calendarId = null, viewer }) {
  const row = integrationId
    ? await prisma.projectIntegration.findUnique({ where: { id: integrationId }, select: { accountId: true, accountEmail: true, type: true } })
    : await prisma.googleCalendarConnection.findUnique({ where: { id: calendarId }, select: { accountId: true, accountEmail: true } })
  if (!row || (integrationId && !GOOGLE_INTEGRATION_TYPES.includes(row.type))) return { stillConnectedIn: [], unknownAccount: false }
  if (!accountKey(row)) return { stillConnectedIn: [], unknownAccount: true }
  const uses = await listGoogleUses(prisma, row, {
    excludeIntegrationIds: integrationId ? [integrationId] : [],
    excludeCalendarIds:    calendarId ? [calendarId] : [],
  })
  return { stillConnectedIn: describeUses(uses, viewer), unknownAccount: false }
}

/**
 * Borra las filas de conexión indicadas y revoca en Google las cuentas que quedan
 * sin ningún otro uso.
 *
 * Por cada cuenta de Google, en una transacción con un lock de Postgres por cuenta:
 * cuenta los otros usos, corre `inTx` (el borrado de datos locales que tiene que ir
 * junto), borra las filas y confirma. Con dos desconexiones simultáneas de la misma
 * cuenta, la segunda espera el lock, ve que la primera ya no está y es la que revoca:
 * la última siempre revoca. El pedido a Google va después del commit (no se sostiene
 * una transacción abierta esperando una llamada HTTP).
 *
 * @param {object}   opts
 * @param {number[]} [opts.integrationIds]  ProjectIntegration a soltar (las que no son de Google se borran sin revocar)
 * @param {number[]} [opts.calendarIds]     GoogleCalendarConnection a soltar
 * @param {object}   [opts.viewer]          { workspaceId, userId } para describir dónde sigue conectada
 * @param {Function} [opts.inTx]            async (tx) => {} — borrado local que va en la misma transacción
 * @returns {Promise<{ revoked: number, kept: number, unknownAccount: number, stillConnectedIn: string[] }>}
 */
async function releaseGoogleConnections({ integrationIds = [], calendarIds = [], viewer = null, inTx = null } = {}) {
  const [integrations, calendars] = await Promise.all([
    integrationIds.length
      ? prisma.projectIntegration.findMany({ where: { id: { in: integrationIds } }, select: { id: true, type: true, accountId: true, accountEmail: true, accessToken: true, refreshToken: true } })
      : [],
    calendarIds.length
      ? prisma.googleCalendarConnection.findMany({ where: { id: { in: calendarIds } }, select: { id: true, accountId: true, accountEmail: true, accessToken: true, refreshToken: true } })
      : [],
  ])

  // Agrupar por cuenta de Google. Las que no son de Google, y las de cuenta
  // desconocida, van a un grupo sin revocación.
  const groups = new Map()
  const noRevoke = { integrations: [], calendars: [], unknown: 0 }
  for (const i of integrations) {
    const key = GOOGLE_INTEGRATION_TYPES.includes(i.type) ? accountKey(i) : null
    if (!key) { noRevoke.integrations.push(i); if (GOOGLE_INTEGRATION_TYPES.includes(i.type)) noRevoke.unknown++; continue }
    if (!groups.has(key)) groups.set(key, { integrations: [], calendars: [] })
    groups.get(key).integrations.push(i)
  }
  for (const c of calendars) {
    const key = accountKey(c)
    if (!key) { noRevoke.calendars.push(c); noRevoke.unknown++; continue }
    if (!groups.has(key)) groups.set(key, { integrations: [], calendars: [] })
    groups.get(key).calendars.push(c)
  }

  const allIntegrationIds = integrations.map(i => i.id)
  const allCalendarIds    = calendars.map(c => c.id)
  const deleteRows = async (tx, ints, cals) => {
    if (ints.length) await tx.projectIntegration.deleteMany({ where: { id: { in: ints.map(i => i.id) } } })
    if (cals.length) await tx.googleCalendarConnection.deleteMany({ where: { id: { in: cals.map(c => c.id) } } })
  }

  const result = { revoked: 0, kept: 0, unknownAccount: noRevoke.unknown, stillConnectedIn: [] }
  const toRevoke = []
  let ranInTx = false

  for (const [key, group] of groups) {
    const sample = group.integrations[0] || group.calendars[0]
    const remaining = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${'google-account:' + key}))`
      const uses = await listGoogleUses(tx, sample, { excludeIntegrationIds: allIntegrationIds, excludeCalendarIds: allCalendarIds })
      if (inTx && !ranInTx) { await inTx(tx); ranInTx = true }
      await deleteRows(tx, group.integrations, group.calendars)
      return uses
    }, { timeout: 15000 })

    const others = remaining.integrations.length + remaining.calendars.length
    if (others === 0) {
      const withToken = [...group.integrations, ...group.calendars]
      const tokenRow = withToken.find(r => r.refreshToken) || withToken.find(r => r.accessToken)
      if (tokenRow) toRevoke.push(tokenRow.refreshToken || tokenRow.accessToken)
    } else {
      result.kept++
      if (viewer) result.stillConnectedIn.push(...describeUses(remaining, viewer))
    }
  }

  if (noRevoke.integrations.length || noRevoke.calendars.length || (inTx && !ranInTx)) {
    await prisma.$transaction(async (tx) => {
      if (inTx && !ranInTx) { await inTx(tx); ranInTx = true }
      await deleteRows(tx, noRevoke.integrations, noRevoke.calendars)
    })
    if (noRevoke.unknown) console.log(`[GoogleRevoke] ${noRevoke.unknown} conexión(es) de Google sin cuenta conocida: se borran sin revocar en Google.`)
  }

  for (const enc of toRevoke) {
    let token = null
    try { token = decrypt(enc) } catch { /* token ilegible: no hay nada que revocar */ }
    const r = await revokeGoogleToken(token)
    if (r.ok) result.revoked++
  }

  result.stillConnectedIn = [...new Set(result.stillConnectedIn)]
  return result
}

module.exports = {
  revokeGoogleToken,
  releaseGoogleConnections,
  previewRelease,
  listGoogleUses,
  describeUses,
  GOOGLE_INTEGRATION_TYPES,
}
