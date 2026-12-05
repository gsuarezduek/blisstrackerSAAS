const bcrypt = require('bcryptjs')
const jwt = require('jsonwebtoken')
const prisma = require('../../lib/prisma')
const stripe  = require('../../lib/stripe')
const { sendPlatformNotification, platformCard, escHtml } = require('../../services/email.service')
const { getSetting } = require('../../lib/platformSettings')
const { seedDefaults } = require('../../services/workspaceSeed.service')
const { validatePassword } = require('../../lib/passwordPolicy')
const { createAndSendVerificationEmail } = require('../../lib/emailVerification')
const { normalizeEmail } = require('../../lib/normalizeEmail')
const { describeBenefit, validateCodeForRedemption } = require('../../lib/invitationCodes')

// Slug de workspace: minúsculas, números y guiones, 2-30. Sin `--`: ese separador
// lo usa la dirección de PRUEBA del frontend (`<slug>--preview.blisstracker.app`,
// ver frontend/src/utils/domain.js), y un workspace llamado `bliss--preview` le
// robaría la dirección a la de prueba de `bliss`.
function isValidSlug(slug) {
  return typeof slug === 'string' && /^[a-z0-9-]{2,30}$/.test(slug) && !slug.includes('--')
}

/**
 * GET /api/workspaces/mine
 * Lista todos los workspaces del usuario autenticado.
 */
async function getMine(req, res, next) {
  try {
    const members = await prisma.workspaceMember.findMany({
      where: { userId: req.user.userId, active: true },
      include: { workspace: { select: { id: true, name: true, slug: true, status: true } } },
    })
    const workspaceIds = members.map(m => m.workspace.id)
    const unreadGroups = workspaceIds.length
      ? await prisma.notification.groupBy({
          by: ['workspaceId'],
          where: { userId: req.user.userId, workspaceId: { in: workspaceIds }, read: false },
          _count: true,
        })
      : []
    const unreadByWorkspace = Object.fromEntries(unreadGroups.map(g => [g.workspaceId, g._count]))
    res.json(members.map(m => ({
      id:          m.workspace.id,
      name:        m.workspace.name,
      slug:        m.workspace.slug,
      role:        m.role,
      hasUnread:   !!unreadByWorkspace[m.workspace.id],
    })))
  } catch (err) { next(err) }
}

/**
 * POST /api/workspaces
 * Crear un nuevo workspace. Dos casos, mismo endpoint (usa `optionalAuth`):
 *  - Registro público (sin sesión): Body { workspaceName, slug, ownerName, ownerEmail, ownerPassword }
 *    — solo para una cuenta NUEVA; con un email ya registrado responde 409 ACCOUNT_EXISTS.
 *  - Usuario ya logueado crea un workspace ADICIONAL (req.user presente): Body { workspaceName, slug }
 *    — reutiliza la cuenta de la sesión, sin pedir contraseña de nuevo.
 */
async function createWorkspace(req, res, next) {
  try {
    const { workspaceName, slug, invitationCode } = req.body
    const authedUserId = req.user?.userId ?? null

    let ownerName, ownerEmail, ownerPassword
    if (!authedUserId) {
      ;({ ownerName, ownerEmail, ownerPassword } = req.body)
      ownerEmail = normalizeEmail(ownerEmail)
    }

    if (!workspaceName || !slug || (!authedUserId && (!ownerName || !ownerEmail || !ownerPassword))) {
      return res.status(400).json({ error: 'Todos los campos son requeridos' })
    }

    // Validar slug: solo lowercase, números y guiones
    if (!isValidSlug(slug)) {
      return res.status(400).json({ error: 'El slug solo puede contener letras minúsculas, números y guiones (2-30 caracteres, sin dos guiones seguidos)' })
    }

    const [trialDays, defaultTokenLimit, defaultStorageLimit] = await Promise.all([
      getSetting('trialDays'),
      getSetting('defaultMonthlyTokenLimit'),
      getSetting('defaultStorageLimitMb'),
    ])

    // Código de invitación (opcional): se valida antes de abrir la transacción para fallar
    // rápido con un 400 descriptivo. Si el beneficio es 'extra_trial_days', redefine el largo
    // del trial (reemplaza al default, no se suma). El resto de los beneficios (descuento/meses
    // gratis) no tienen efecto inmediato acá — se aplican solos más adelante en el Checkout
    // (ver billing.controller.js `createCheckout`), vía el cupón de Stripe guardado en el código.
    let invitationCodeRow = null
    if (invitationCode) {
      try {
        invitationCodeRow = await validateCodeForRedemption(invitationCode, prisma)
      } catch (err) {
        return res.status(err.status || 400).json({ error: err.error || 'Código de invitación inválido' })
      }
    }

    const trialEndsAt = new Date()
    trialEndsAt.setDate(trialEndsAt.getDate() + (invitationCodeRow?.benefitType === 'extra_trial_days' ? invitationCodeRow.benefitValue : trialDays))

    let existingOwner = null
    let hashed = null

    if (authedUserId) {
      // Usuario ya logueado: reutilizamos su cuenta tal cual, sin volver a pedir contraseña.
      existingOwner = await prisma.user.findUnique({ where: { id: authedUserId } })
      if (!existingOwner) {
        return res.status(401).json({ error: 'Tu sesión no es válida. Volvé a iniciar sesión.' })
      }
    } else {
      // Registro público: SOLO cuentas nuevas. Si el email ya tiene cuenta, el registro no
      // acepta su contraseña: hay que iniciar sesión (el login pide el 2FA) y crear el
      // workspace con la sesión. Antes la validaba acá con bcrypt y emitía un JWT de sesión
      // sin pasar por el segundo factor, con el rate limit global en vez del del login.
      // Que el email exista ya lo dice GET /auth/check-email (la pantalla lo consulta);
      // lo que deja de haber es un oráculo para probar contraseñas.
      // Case-insensitive: el email de una cuenta existente puede tener otro casing (ver normalizeEmail).
      const taken = await prisma.user.findFirst({
        where:  { email: { equals: ownerEmail, mode: 'insensitive' } },
        select: { id: true },
      })
      if (taken) {
        return res.status(409).json({
          error: 'Ya existe una cuenta con ese email. Iniciá sesión para crear otro workspace.',
          code:  'ACCOUNT_EXISTS',
        })
      }
      const pwErr = validatePassword(ownerPassword)
      if (pwErr) return res.status(400).json({ error: pwErr })
      hashed = await bcrypt.hash(ownerPassword, 10)
    }

    const result = await prisma.$transaction(async (tx) => {
      // Revalidar el código dentro de la transacción (vigencia/cupo pueden haber cambiado
      // entre el check de arriba y este punto) e incrementar el uso atómicamente.
      let redeemedCodeId = null
      if (invitationCodeRow) {
        const fresh = await validateCodeForRedemption(invitationCodeRow.code, tx)
        await tx.invitationCode.update({ where: { id: fresh.id }, data: { usesCount: { increment: 1 } } })
        redeemedCodeId = fresh.id
      }

      // Crear workspace
      const workspace = await tx.workspace.create({
        data: {
          name: workspaceName, slug, status: 'trialing', trialEndsAt,
          monthlyTokenLimit: defaultTokenLimit, storageLimitMb: defaultStorageLimit,
          invitationCodeId: redeemedCodeId,
          invitationCodeRedeemedAt: redeemedCodeId ? new Date() : null,
        },
      })

      // Reutiliza al owner ya resuelto arriba (sesión activa, o email con cuenta existente);
      // si es una cuenta nueva, la crea ahora.
      let owner = existingOwner
      if (!owner) {
        owner = await tx.user.create({
          data: { name: ownerName, email: ownerEmail, password: hashed, emailVerified: false },
        })
      }

      // Crear WorkspaceMember como owner
      await tx.workspaceMember.create({
        data: {
          workspaceId: workspace.id,
          userId: owner.id,
          role: 'owner',
          active: true,
        },
      })

      // Crear suscripción en trial
      await tx.subscription.create({
        data: {
          workspaceId: workspace.id,
          status: 'trialing',
          planName: 'pro',
        },
      })

      // Crear proyecto por defecto con el nombre del workspace
      await tx.project.create({
        data: {
          workspaceId: workspace.id,
          name: workspaceName,
          members: { create: [{ userId: owner.id }] },
        },
      })

      // Catálogo base (Service "Marketing Digital" + Rol "Project Manager") — a
      // diferencia del proyecto demo (ver más abajo), esto no tiene huella visible en
      // el Dashboard, así que se crea siempre, elija lo que elija el admin en el
      // wizard de onboarding.
      await seedDefaults(workspace.id, tx)

      return { workspace, owner }
    })

    // El proyecto "Demo — Aprendé BlissTracker" con 8 tareas variadas ya NO se crea acá
    // automáticamente — el wizard de onboarding (primer login) le pregunta al owner si
    // quiere arrancar vacío o cargar el ejemplo, y en ese caso dispara
    // POST /workspaces/current/demo-project (ver `deleteDemoProject`/`seedWorkspace` en
    // workspace/deletion.controller.js). Si se corre, sigue haciéndolo con el cliente
    // normal (no `tx`) y DESPUÉS de esta transacción — mismo motivo de siempre: un fallo
    // ahí nunca debe poder hacer rollback del workspace/owner ya creados, y antes de
    // separarlo de la transacción principal, una tarea demo IN_PROGRESS podía violar la
    // constraint `one_active_task_per_user` (global, no por workspace — típico en una
    // cuenta existente creando un workspace adicional) y tirar abajo TODO el registro en
    // silencio.

    // El owner ya queda logueado automáticamente (ver token más abajo), así que
    // no hace falta un email que lo mande a un login manual: en su lugar le
    // pedimos confirmar el email. Solo si aún no está verificado (owner nuevo,
    // o una cuenta existente que nunca lo confirmó) — evita reenviar de más.
    if (!result.owner.emailVerified) {
      createAndSendVerificationEmail(result.owner.id, result.owner.email, result.owner.name, {
        slug: result.workspace.slug,
        workspaceId: result.workspace.id,
      }).catch(err => console.error('[Workspace] Error enviando email de verificación:', err.message))
    }

    // Aviso interno al equipo BlissTracker: nuevo workspace registrado.
    sendPlatformNotification('newWorkspace', {
      workspaceId: result.workspace.id,
      subject: `🚀 Nuevo workspace: ${result.workspace.name}`,
      bodyHtml: platformCard('🚀 Nuevo workspace registrado', [
        ['Workspace', escHtml(result.workspace.name)],
        ['Slug',      `${result.workspace.slug}.${process.env.APP_DOMAIN || 'blisstracker.app'}`],
        ['Owner',     `${escHtml(result.owner.name)} (${escHtml(result.owner.email)})${authedUserId ? ' — workspace adicional' : ''}`],
        ['Estado',    'Trial'],
      ], '#16a34a'),
    })

    // Crear Stripe Customer de forma asíncrona (no bloquea el registro si Stripe falla)
    if (stripe) {
      stripe.customers.create({
        name:  workspaceName,
        email: result.owner.email,
        metadata: { workspaceId: String(result.workspace.id), slug },
      }).then(customer =>
        prisma.workspace.update({
          where: { id: result.workspace.id },
          data:  { stripeCustomerId: customer.id },
        })
      ).catch(err => console.error('[Stripe] Error creando customer:', err.message))
    }

    // Auto-login: el owner ya tiene una sesión válida (usuario existente que creó un
    // workspace adicional) o definió su contraseña en el formulario (usuario nuevo), así
    // que lo logueamos directo en su workspace recién creado (el frontend canjea
    // este token por un código de un solo uso y navega a /auth?code=, el mismo
    // mecanismo que usa el login normal) en vez de
    // mandarlo a una pantalla de login.
    const token = jwt.sign(
      {
        userId:       result.owner.id,
        workspaceId:  result.workspace.id,
        role:         'owner',
        teamRole:     '',
        isSuperAdmin: result.owner.isSuperAdmin ?? false,
        name:         result.owner.name,
        email:        result.owner.email,
      },
      process.env.JWT_SECRET,
      { expiresIn: '12h' }
    )

    res.status(201).json({
      workspace: { id: result.workspace.id, name: result.workspace.name, slug: result.workspace.slug },
      user: { id: result.owner.id, name: result.owner.name, email: result.owner.email },
      token,
    })
  } catch (err) {
    // Código de invitación perdió vigencia/cupo justo entre el check previo y la
    // revalidación dentro de la transacción (carrera entre dos registros concurrentes).
    if (err?.status && err?.error) {
      return res.status(err.status).json({ error: err.error })
    }
    console.error('[createWorkspace] error:', err.message, err.meta ?? '')
    if (err.code === 'P2002') {
      const target = err.meta?.target ?? []
      const fields = Array.isArray(target) ? target : [target]
      if (fields.some(f => String(f).includes('slug'))) {
        return res.status(409).json({ error: 'El subdominio ya está en uso. Elegí otro.', field: 'slug' })
      }
      if (fields.some(f => String(f).includes('email'))) {
        return res.status(409).json({ error: 'El email ya tiene una cuenta asociada.', field: 'email' })
      }
      return res.status(409).json({ error: 'El subdominio o email ya está en uso.', field: 'unknown' })
    }
    next(err)
  }
}

/**
 * GET /api/workspaces/check-invitation-code?code=XXXX
 * Verifica en tiempo real si un código de invitación es válido, para mostrarle al usuario
 * el beneficio en el formulario de registro antes de enviarlo.
 */
async function checkInvitationCode(req, res, next) {
  try {
    const { code } = req.query
    try {
      const ic = await validateCodeForRedemption(code, prisma)
      return res.json({ valid: true, benefitLabel: describeBenefit(ic) })
    } catch (err) {
      return res.json({ valid: false, reason: err.error || 'Código inválido' })
    }
  } catch (err) { next(err) }
}

/**
 * GET /api/workspaces/check-slug?slug=mi-empresa
 * Verifica en tiempo real si un slug está disponible.
 */
async function checkSlug(req, res, next) {
  try {
    const { slug } = req.query
    if (!slug || !isValidSlug(slug)) {
      return res.json({ available: false, reason: 'format' })
    }
    const existing = await prisma.workspace.findUnique({ where: { slug }, select: { id: true } })
    res.json({ available: !existing })
  } catch (err) { next(err) }
}

/**
 * GET /api/workspaces/info
 * Información pública del workspace (sin auth). Usada por el frontend en la página de login.
 * Lee el header X-Workspace para identificar el workspace.
 */
async function getInfo(req, res, next) {
  try {
    const slug = req.headers['x-workspace']
    if (!slug) return res.status(400).json({ error: 'Header X-Workspace requerido' })

    const workspace = await prisma.workspace.findUnique({
      where: { slug },
      select: { id: true, name: true, slug: true, status: true, timezone: true, attendanceTrackingEnabled: true, productivityEnabled: true, lateToleranceMins: true, onboardingCompletedAt: true, marketingDisabledSections: true },
    })
    if (!workspace) return res.status(404).json({ error: 'Workspace no encontrado' })

    res.json({
      ...workspace,
      marketingDisabledSections: JSON.parse(workspace.marketingDisabledSections || '[]'),
    })
  } catch (err) { next(err) }
}

module.exports = { getMine, createWorkspace, checkSlug, checkInvitationCode, getInfo }
