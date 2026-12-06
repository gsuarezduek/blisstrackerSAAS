const crypto = require('crypto')
const prisma = require('../lib/prisma')
const { generateToken } = require('../lib/mcpTokens')
const { assertPublicUrl } = require('../lib/safeUrl')
const { encrypt } = require('../lib/encryption')
const { DEFAULT_MODEL, DEFAULT_API_URL, WAKE_PROVIDERS } = require('../services/agentWake.service')
const { moveAgents, getOwnFolder } = require('../services/agentFolders.service')

// Autoadministración de tokens de McpToken desde el propio perfil del usuario
// (Preferencias → Agentes IA) — a diferencia de backend/scripts/mcp-*-token.js
// (uso interno/ops), acá cada usuario gestiona SOLO sus propios tokens en el
// workspace actual (req.user.userId + req.workspace.id), sin pasar por un admin.

// `webhookSecret` SÍ viaja: sin verlo no se puede verificar la firma del otro lado, y
// quien lee esto es el dueño del token (que ya tiene el Bearer, bastante más sensible).
const TOKEN_SELECT = {
  id: true, label: true, createdAt: true, lastUsedAt: true, revokedAt: true, workReminderMins: true,
  webhookUrl: true, webhookSecret: true, webhookLastAt: true, webhookLastStatus: true,
  wakeEnabled: true, wakeLastAt: true, wakeLastStatus: true,
  // Identidad, para la fila compacta (avatar, rol, descripción).
  color: true, teamRole: true, description: true,
  // Compartir con el equipo: el dueño ve la URL guardada aunque esté apagado.
  shareable: true, shareUrl: true,
  // Carpeta personal (ver "Carpetas de agentes" en docs/claude/agentes-ia.md). Va acá,
  // en lo del dueño, y NO en el roster /api/agents: las carpetas son de cada uno.
  folderId: true,
  folder: { select: { id: true, name: true, projectId: true, archivedAt: true } },
  // Intentos rechazados que SÍ se pueden atribuir a este token (ver
  // services/mcpAuthFailure.service.js): un conector que quedó apuntando a un token
  // revocado. Los rechazos por un valor que no coincide con ningún hash son anónimos
  // y no cuelgan de ninguna fila, así que no aparecen acá.
  authFailures: {
    select: { attempts: true, firstAt: true, lastAt: true, ip: true, userAgent: true },
    orderBy: { lastAt: 'desc' },
    take: 1,
  },
}

// Opciones del recordatorio de "registrá en qué estás trabajando" (ver mcp/workReminder.js).
const WORK_REMINDER_OPTIONS = [0, 15, 30, 60, 120, 240]

async function listMine(req, res, next) {
  try {
    const tokens = await prisma.mcpToken.findMany({
      where: { userId: req.user.userId, workspaceId: req.workspace.id },
      select: {
        ...TOKEN_SELECT,
        // Cuánto historial quedaría sin nombre si se borra la fila. Las 17 FKs a
        // McpToken son `SetNull`, así que borrar un agente no borra su trabajo: lo deja
        // rotulado como "Agente eliminado". Se informan las tres que se ven en la UI
        // para poder avisar ANTES de borrar, en vez de descubrirlo después en el
        // historial de un proyecto.
        _count: { select: { agentTasks: true, createdTasks: true, taskComments: true } },
      },
      orderBy: { createdAt: 'desc' },
    })
    res.json(tokens.map(t => {
      const { _count, ...rest } = t
      return { ...rest, historyCount: _count.agentTasks + _count.createdTasks + _count.taskComments }
    }))
  } catch (err) { next(err) }
}

async function createMine(req, res, next) {
  try {
    const label = typeof req.body?.label === 'string' ? req.body.label.trim().slice(0, 120) : ''
    const workspaceId = req.workspace.id
    const userId = req.user.userId

    // `folderId` opcional: el token nace en esa carpeta (y, si está vinculada, en el
    // equipo de su proyecto). Se valida ANTES de crear para no dejar un token suelto
    // por una carpeta inexistente.
    const folderId = req.body?.folderId ?? null
    if (folderId !== null) {
      const folder = await getOwnFolder({ workspaceId, userId, folderId })
      if (folder.archivedAt) return res.status(400).json({ error: 'La carpeta está archivada' })
    }

    const { token, tokenHash } = generateToken()
    let row = await prisma.mcpToken.create({
      data: { workspaceId, userId, tokenHash, label: label || null },
      select: TOKEN_SELECT,
    })
    if (folderId !== null) {
      await moveAgents({ workspaceId, userId, agentIds: [row.id], folderId })
      row = await prisma.mcpToken.findUnique({ where: { id: row.id }, select: TOKEN_SELECT })
    }

    // El valor en claro se devuelve UNA sola vez — no queda persistido (solo su hash).
    res.status(201).json({ ...row, token })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    next(err)
  }
}

async function revokeMine(req, res, next) {
  try {
    const id = Number(req.params.id)
    const row = await prisma.mcpToken.findUnique({ where: { id } })
    if (!row || row.userId !== req.user.userId || row.workspaceId !== req.workspace.id) {
      return res.status(404).json({ error: 'Token no encontrado' })
    }
    if (!row.revokedAt) {
      await prisma.mcpToken.update({ where: { id }, data: { revokedAt: new Date() } })
    }
    res.json({ ok: true })
  } catch (err) { next(err) }
}

// DELETE /api/mcp-tokens/:id — borra la fila del agente. **Solo si está revocado**: un
// agente activo se revoca primero (dos pasos a propósito, porque esto no se deshace).
//
// Lo que se pierde: las 17 FKs a McpToken son `SetNull`, así que el trabajo del agente
// NO se borra — queda en el historial, en las métricas y en el informe al cliente, pero
// sin su nombre ("Agente eliminado"). Por eso `listMine` devuelve `historyCount` y la UI
// avisa con el número antes de pedir confirmación.
async function destroyMine(req, res, next) {
  try {
    const id = Number(req.params.id)
    const row = await prisma.mcpToken.findUnique({ where: { id }, select: { id: true, userId: true, workspaceId: true, revokedAt: true } })
    if (!row || row.userId !== req.user.userId || row.workspaceId !== req.workspace.id) {
      return res.status(404).json({ error: 'Token no encontrado' })
    }
    if (!row.revokedAt) {
      return res.status(400).json({ error: 'Revocá el agente antes de borrarlo: mientras esté activo, su token sigue sirviendo para conectarse.' })
    }
    await prisma.mcpToken.delete({ where: { id } })
    res.json({ ok: true })
  } catch (err) { next(err) }
}

// PATCH /api/mcp-tokens/:id — config de ese agente. Campos independientes, se manda
// solo el que cambia:
//   { workReminderMins } — cada cuánto se le recuerda registrar en qué trabaja (0 = nunca)
//   { webhookUrl }       — a dónde avisarle cuando hay una novedad ('' o null = sin webhook)
//   { wakeEnabled }      — si el backend lo invoca por la API del proveedor
//   { folderId }         — moverlo a una carpeta propia (null = "Sin carpeta"); aplica
//                          la entrada/salida del equipo del proyecto vinculado
async function updateMine(req, res, next) {
  try {
    const id = Number(req.params.id)
    const row = await prisma.mcpToken.findUnique({ where: { id } })
    if (!row || row.userId !== req.user.userId || row.workspaceId !== req.workspace.id) {
      return res.status(404).json({ error: 'Token no encontrado' })
    }

    const data = {}

    if (req.body?.workReminderMins !== undefined) {
      const mins = Number(req.body.workReminderMins)
      if (!WORK_REMINDER_OPTIONS.includes(mins)) {
        return res.status(400).json({ error: `workReminderMins tiene que ser uno de: ${WORK_REMINDER_OPTIONS.join(', ')}` })
      }
      data.workReminderMins = mins
    }

    if (req.body?.webhookUrl !== undefined) {
      const raw = typeof req.body.webhookUrl === 'string' ? req.body.webhookUrl.trim() : ''
      if (!raw) {
        // Sacar el webhook se lleva el secret: si mañana se configura otra URL, es otro
        // receptor y tiene que ser otro secret.
        Object.assign(data, { webhookUrl: null, webhookSecret: null, webhookLastAt: null, webhookLastStatus: null })
      } else {
        // Se valida acá y de nuevo al enviar (una IP puede cambiar entre una cosa y la
        // otra — SSRF por DNS rebinding, ver agentWebhook.service.js).
        try {
          await assertPublicUrl(raw)
        } catch (e) {
          return res.status(400).json({ error: `URL no permitida: ${e.message}` })
        }
        data.webhookUrl = raw
        // El secret se genera una vez y se conserva al cambiar de URL dentro del mismo
        // receptor: si se regenerara, habría que ir a actualizarlo del otro lado.
        if (!row.webhookSecret) data.webhookSecret = crypto.randomBytes(32).toString('hex')
      }
    }

    if (req.body?.wakeEnabled !== undefined) data.wakeEnabled = !!req.body.wakeEnabled

    const moving = req.body?.folderId !== undefined
    if (!Object.keys(data).length && !moving) return res.status(400).json({ error: 'Nada que actualizar' })

    if (moving) {
      await moveAgents({
        workspaceId: req.workspace.id, userId: req.user.userId, agentIds: [id], folderId: req.body.folderId,
      })
    }
    const updated = Object.keys(data).length
      ? await prisma.mcpToken.update({ where: { id }, data, select: TOKEN_SELECT })
      : await prisma.mcpToken.findUnique({ where: { id }, select: TOKEN_SELECT })
    res.json(updated)
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    next(err)
  }
}

// POST /api/mcp-tokens/:id/duplicate  { label?, folderId? } — un agente nuevo armado
// como otro ("SEO – Cliente B" a partir de "SEO – Cliente A"). Solo el dueño, sobre un
// agente propio y vivo. Copia lo que es configuración: descripción, rol, color,
// recordatorio, canales y si es compartible. Lo que NO copia, a propósito:
//   - el secret del webhook: se genera uno nuevo (es otro receptor que firmar);
//   - el link para compartir: apunta al agente original en Grok, la copia todavía no
//     tiene el suyo (queda compartible pero sin link, y la UI lo avisa);
//   - los proyectos: los pone la carpeta elegida (si está vinculada), no el original;
//   - historial, salud y uso: es un agente nuevo.
// El token nuevo se devuelve en claro UNA sola vez, igual que al crear.
async function duplicateMine(req, res, next) {
  try {
    const id = Number(req.params.id)
    const workspaceId = req.workspace.id
    const userId = req.user.userId
    const src = await prisma.mcpToken.findUnique({ where: { id } })
    if (!src || src.userId !== userId || src.workspaceId !== workspaceId) {
      return res.status(404).json({ error: 'Token no encontrado' })
    }
    if (src.revokedAt) return res.status(400).json({ error: 'No se puede duplicar un agente revocado' })

    const rawLabel = typeof req.body?.label === 'string' ? req.body.label.trim().slice(0, 120) : ''
    const label = rawLabel || `${src.label || `Agente #${src.id}`} (copia)`.slice(0, 120)

    // Por default, en la misma carpeta que el original. `null` explícito = "Sin carpeta".
    const folderId = req.body?.folderId !== undefined ? req.body.folderId : src.folderId
    if (folderId !== null && folderId !== undefined) {
      const folder = await getOwnFolder({ workspaceId, userId, folderId })
      if (folder.archivedAt) return res.status(400).json({ error: 'La carpeta está archivada' })
    }

    const { token, tokenHash } = generateToken()
    const created = await prisma.mcpToken.create({
      data: {
        workspaceId, userId, tokenHash, label,
        description: src.description,
        teamRole: src.teamRole,
        color: src.color,
        workReminderMins: src.workReminderMins,
        webhookUrl: src.webhookUrl,
        webhookSecret: src.webhookUrl ? crypto.randomBytes(32).toString('hex') : null,
        wakeEnabled: src.wakeEnabled,
        shareable: src.shareable,
      },
      select: { id: true },
    })
    if (folderId !== null && folderId !== undefined) {
      await moveAgents({ workspaceId, userId, agentIds: [created.id], folderId })
    }
    const row = await prisma.mcpToken.findUnique({ where: { id: created.id }, select: TOKEN_SELECT })
    res.status(201).json({ ...row, token })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    next(err)
  }
}

// ─── Acciones en bloque (limpieza) ───────────────────────────────────────────
// Ids del body: enteros positivos, sin repetir, con un tope para que un body enorme no
// arme una consulta enorme.
const BULK_MAX = 200
function bulkIds(raw) {
  if (!Array.isArray(raw)) return []
  return [...new Set(raw.map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, BULK_MAX)
}

// POST /api/mcp-tokens/bulk-revoke  { agentIds } — revoca varios agentes propios. Todo
// o nada: si alguno no es del usuario, 404 y no se revoca ninguno.
async function bulkRevokeMine(req, res, next) {
  try {
    const ids = bulkIds(req.body?.agentIds)
    if (!ids.length) return res.status(400).json({ error: 'No hay agentes para revocar' })
    const owned = await prisma.mcpToken.findMany({
      where: { id: { in: ids }, userId: req.user.userId, workspaceId: req.workspace.id },
      select: { id: true },
    })
    if (owned.length !== ids.length) return res.status(404).json({ error: 'Token no encontrado' })
    const { count } = await prisma.mcpToken.updateMany({
      where: { id: { in: ids }, revokedAt: null },
      data: { revokedAt: new Date() },
    })
    res.json({ ok: true, revoked: count })
  } catch (err) { next(err) }
}

// POST /api/mcp-tokens/bulk-move  { agentIds, folderId: number|null } — mueve varios
// agentes propios a una carpeta o a "Sin carpeta", con las reglas de equipo de siempre.
async function bulkMoveMine(req, res, next) {
  try {
    if (req.body?.folderId === undefined) return res.status(400).json({ error: 'Falta folderId (null = Sin carpeta)' })
    const result = await moveAgents({
      workspaceId: req.workspace.id,
      userId: req.user.userId,
      agentIds: bulkIds(req.body?.agentIds),
      folderId: req.body.folderId,
    })
    res.json(result)
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    next(err)
  }
}

// ─── Despertador: config del workspace ───────────────────────────────────────
// La API key del proveedor (hoy xAI) la paga el workspace, así que vive en Workspace y
// la toca solo un admin/owner — a diferencia del resto de esta pantalla, que es
// self-service. Nunca se devuelve: solo si está puesta o no.

async function getWakeConfig(req, res, next) {
  try {
    const ws = await prisma.workspace.findUnique({
      where: { id: req.workspace.id },
      select: { agentWakeApiKey: true, agentWakeModel: true, agentWakeApiUrl: true },
    })
    res.json({
      configured: !!ws?.agentWakeApiKey,
      model: ws?.agentWakeModel || DEFAULT_MODEL,
      defaultModel: DEFAULT_MODEL,
      apiUrl: ws?.agentWakeApiUrl || DEFAULT_API_URL,
      defaultApiUrl: DEFAULT_API_URL,
      providers: WAKE_PROVIDERS,
      canEdit: ['admin', 'owner'].includes(req.workspaceMember?.role),
    })
  } catch (err) { next(err) }
}

// PUT /api/mcp-tokens/wake-config  { apiKey?, model? } — apiKey '' borra la guardada.
async function saveWakeConfig(req, res, next) {
  try {
    const data = {}
    if (req.body?.apiKey !== undefined) {
      const raw = typeof req.body.apiKey === 'string' ? req.body.apiKey.trim() : ''
      // Cifrada con AES-256-GCM, mismo mecanismo que los tokens de ProjectIntegration y
      // las credenciales de ProjectAccess: en claro no queda en la DB.
      data.agentWakeApiKey = raw ? encrypt(raw) : null
    }
    if (req.body?.model !== undefined) {
      const m = typeof req.body.model === 'string' ? req.body.model.trim().slice(0, 80) : ''
      data.agentWakeModel = m || null
    }
    if (req.body?.apiUrl !== undefined) {
      const raw = typeof req.body.apiUrl === 'string' ? req.body.apiUrl.trim() : ''
      if (!raw) {
        data.agentWakeApiUrl = null // vuelve al default en código (xAI)
      } else {
        // Se valida como el webhook del agente y por lo mismo: es una request que SALE
        // del servidor, y acá encima lleva la API key del workspace en el header. Una URL
        // interna (o un DNS que resuelva a una IP privada) sería SSRF con credencial.
        try {
          await assertPublicUrl(raw)
        } catch (e) {
          return res.status(400).json({ error: `URL no permitida: ${e.message}` })
        }
        data.agentWakeApiUrl = raw.slice(0, 300)
      }
    }
    if (!Object.keys(data).length) return res.status(400).json({ error: 'Nada que actualizar' })

    await prisma.workspace.update({ where: { id: req.workspace.id }, data })
    // Apagar la key deja a los agentes con `wakeEnabled` sin forma de arrancar: el
    // despertador lo registra en `wakeLastStatus` la próxima vez que haya una novedad.
    res.json({ ok: true })
  } catch (err) { next(err) }
}

module.exports = {
  listMine, createMine, revokeMine, destroyMine, updateMine, duplicateMine, bulkRevokeMine, bulkMoveMine,
  getWakeConfig, saveWakeConfig, WORK_REMINDER_OPTIONS,
}
