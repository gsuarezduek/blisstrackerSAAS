const prisma = require('../lib/prisma')
const { hasModuleAccess } = require('../lib/moduleAccess')
const { isImpersonation } = require('../lib/jwt')

// Métodos HTTP de solo lectura — nunca se bloquean por billing.
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

// Base paths que siguen andando aunque el workspace esté bloqueado por billing
// (past_due, y también suspended/cancelled manual):
//  - /api/billing → el workspace tiene que poder pagar para salir del bloqueo
//  - /api/profile → gestión de cuenta propia (password, preferencias), no es "trabajo del producto"
//  - /api/mcp-tokens → gestión de los propios tokens de Agentes IA (ej. revocar uno
//    comprometido no debería depender de estar al día con el pago)
const PAST_DUE_WRITE_EXEMPT = new Set(['/api/billing', '/api/profile', '/api/mcp-tokens'])

// Escrituras puntuales que se permiten en past_due (lista blanca explícita: método +
// ruta completa). Sin esto, quien queda por encima del límite gratis no podía salir
// sin pagar, y no podía llevarse sus archivos (las descargas en zip son POST).
//  - desactivar un miembro: para volver al límite del plan Gratis. Activar uno lo
//    rechaza el controller (sumaría usuarios).
//  - descargas en zip de la Nube del proyecto y de facturas de Finanzas.
// El resto de las exportaciones son GET y nunca se bloquean.
const PAST_DUE_WRITE_ALLOWED = [
  { method: 'PATCH', path: /^\/api\/workspaces\/current\/members\/\d+\/toggle-active$/ },
  { method: 'POST',  path: /^\/api\/projects\/\d+\/files\/download-zip$/ },
  { method: 'POST',  path: /^\/api\/finanzas\/invoices\/download-zip$/ },
]

function isPastDueWriteAllowed(req) {
  if (PAST_DUE_WRITE_EXEMPT.has(req.baseUrl)) return true
  const path = (req.originalUrl || '').split('?')[0].replace(/\/+$/, '')
  return PAST_DUE_WRITE_ALLOWED.some(r => r.method === req.method && r.path.test(path))
}

/**
 * Resuelve el workspace a partir del header X-Workspace (slug).
 * Inyecta req.workspace y req.workspaceMember.
 *
 * Debe montarse DESPUÉS del middleware `auth` (requiere req.user.userId).
 */
async function resolveWorkspace(req, res, next) {
  const slug = req.headers['x-workspace']
  if (!slug) {
    return res.status(400).json({ error: 'Header X-Workspace requerido' })
  }

  try {
    // Una sola query por request: el workspace + la membresía de ESTE usuario (si
    // existe), en vez de dos findUnique secuenciales. `members` viene filtrado por
    // userId (take: 1). Sin cache → la autorización (rol/active/status) siempre lee
    // el estado fresco; sólo bajamos de 2 round-trips a Postgres a 1.
    //
    // omit: NO traer los blobs pesados (logo/banner, hasta 5 MB c/u). Este query
    // corre en CADA request autenticado; arrastrarlos disparaba el egress de
    // Postgres. Quien necesita los bytes (serve de logo/banner) hace su propio
    // select explícito.
    const row = await prisma.workspace.findUnique({
      where: { slug },
      omit: { logoData: true, bannerData: true, leadWebhookToken: true },
      include: { members: { where: { userId: req.user.userId }, take: 1 } },
    })

    if (!row) {
      return res.status(404).json({ error: 'Workspace no encontrado' })
    }

    // La impersonación queda en el workspace con el que se abrió. Sin esto el
    // header X-Workspace la mueve a cualquier otro workspace del que esa persona
    // sea miembro, y desde ahí se puede cambiar la cuenta.
    if (isImpersonation(req.user) && Number(req.user.workspaceId) !== row.id) {
      return res.status(403).json({ error: 'Esta sesión solo puede usarse en el workspace en el que se abrió.' })
    }

    // Separamos la membresía de los campos del workspace: `workspace` no debe
    // arrastrar la relación `members` al resto del pipeline.
    const { members, ...workspace } = row
    // En producción el include siempre trae `members` (1 query total). El fallback
    // al findUnique explícito sólo aplica si la relación no vino (defensa; nunca en prod).
    const member = members
      ? (members[0] ?? null)
      : await prisma.workspaceMember.findUnique({
          where: { workspaceId_userId: { workspaceId: workspace.id, userId: req.user.userId } },
        })

    if (workspace.status === 'suspended' || workspace.status === 'cancelled') {
      if (!PAST_DUE_WRITE_EXEMPT.has(req.baseUrl) && !req.user?.isSuperAdmin) {
        return res.status(402).json({
          error: 'Workspace suspendido. Verificá el estado de tu suscripción.',
          code:  'WORKSPACE_SUSPENDED',
        })
      }
    }

    // Pago vencido (past_due): se permite leer y pagar, pero se bloquea toda
    // escritura del producto para forzar la activación del plan Pro.
    // Exentos: métodos de lectura, billing/profile y staff (super admins).
    if (
      workspace.status === 'past_due' &&
      !SAFE_METHODS.has(req.method) &&
      !isPastDueWriteAllowed(req) &&
      !req.user?.isSuperAdmin
    ) {
      return res.status(402).json({
        error: 'Tu workspace tiene un pago pendiente. Activá el plan Pro para seguir trabajando.',
        code:  'BILLING_PAST_DUE',
      })
    }

    if (!member || !member.active) {
      return res.status(403).json({ error: 'No sos miembro de este workspace' })
    }

    req.workspace = workspace
    req.workspaceMember = member
    next()
  } catch (err) {
    next(err)
  }
}

/**
 * Requiere que el miembro tenga role "admin" u "owner" en el workspace actual.
 * Debe ir después de resolveWorkspace.
 */
function workspaceAdminOnly(req, res, next) {
  const member = req.workspaceMember
  if (!member || (member.role !== 'admin' && member.role !== 'owner')) {
    return res.status(403).json({ error: 'Se requieren permisos de administrador' })
  }
  next()
}

/**
 * Módulo Ventas (CRM): true si el usuario puede operar el CRM. Acceden admins/
 * owners y los miembros cuyo teamRole está configurado para el módulo `ventas`
 * (ver backend/src/lib/moduleAccess.js — mismo mecanismo que RRHH/EOS/Gamification/
 * Marketing/Contenido). Debe usarse después de resolveWorkspace.
 */
function isSalesUser(req) {
  return hasModuleAccess(req, 'ventas')
}

/**
 * Requiere acceso al módulo de Ventas (equipo comercial o admin) Y que el feature
 * flag 'ventas' esté habilitado para el workspace (grant de SuperAdmin, sin opt-out).
 */
async function salesGuard(req, res, next) {
  try {
    if (!isSalesUser(req)) {
      return res.status(403).json({ error: 'No tenés acceso al módulo de Ventas' })
    }
    if (req.user?.isSuperAdmin) return next()
    const { isFlagEnabledForWorkspace } = require('../lib/featureFlags')
    const flag = await prisma.featureFlag.findUnique({ where: { key: 'ventas' } })
    const disabledKeys = JSON.parse(req.workspace?.disabledFeatureKeys ?? '[]')
    if (!isFlagEnabledForWorkspace(flag, req.workspace?.id, disabledKeys)) {
      return res.status(403).json({ error: 'Este módulo no está habilitado para el workspace', code: 'FEATURE_NOT_ENABLED' })
    }
    next()
  } catch (err) { next(err) }
}

module.exports = { resolveWorkspace, workspaceAdminOnly, isSalesUser, salesGuard }
