const { OAuth2Client } = require('google-auth-library')
const prisma           = require('../lib/prisma')
const { encrypt, decrypt } = require('../lib/encryption')

/**
 * Devuelve un access token válido para la integración.
 * Si está por expirar (< 5 min), lo refresca automáticamente usando el refresh_token.
 *
 * @param {object} integration — registro de ProjectIntegration de Prisma
 * @returns {Promise<string>} access token listo para usar
 */
async function getValidAccessToken(integration) {
  const now       = Date.now()
  const expiresAt = integration.expiresAt?.getTime() ?? 0

  // Reutilizar si todavía es válido por más de 5 minutos
  if (expiresAt - now > 5 * 60 * 1000 && integration.accessToken) {
    return decrypt(integration.accessToken)
  }

  if (!integration.refreshToken) {
    await prisma.projectIntegration.update({
      where: { id: integration.id },
      data:  { status: 'expired' },
    }).catch(err => console.error('[TokenRefresh] Error al marcar integración como expirada:', err.message))
    const e = new Error('No hay refresh token disponible — el usuario debe reconectar la integración')
    e.code = 'TOKEN_EXPIRED'
    throw e
  }

  const client = new OAuth2Client(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
  )
  client.setCredentials({ refresh_token: decrypt(integration.refreshToken) })

  let credentials
  try {
    const result = await client.refreshAccessToken()
    credentials = result.credentials
  } catch (err) {
    const isInvalidGrant = err.message?.includes('invalid_grant') || err.response?.data?.error === 'invalid_grant'
    if (isInvalidGrant) {
      await prisma.projectIntegration.update({
        where: { id: integration.id },
        data:  { status: 'expired' },
      }).catch(err => console.error('[TokenRefresh] Error al marcar integración como expirada:', err.message))
      const e = new Error('El token de Google expiró. Reconectá la integración.')
      e.code = 'TOKEN_EXPIRED'
      throw e
    }
    throw err
  }

  // Persistir nuevo access token
  await prisma.projectIntegration.update({
    where: { id: integration.id },
    data: {
      accessToken: encrypt(credentials.access_token),
      expiresAt:   credentials.expiry_date ? new Date(credentials.expiry_date) : null,
      status:      'active',
    },
  })

  return credentials.access_token
}

/**
 * Confirma contra Google que la autorización de la integración sigue vigente,
 * refrescando el token aunque el access token actual todavía sirva (las YouTube
 * API Services Developer Policies piden chequearlo cada 30 días como máximo).
 *
 * @returns {Promise<'ok'|'revoked'|'error'>}
 *   'ok'      — Google renovó el token: deja la integración `active` y guarda el
 *               token nuevo y `lastAuthCheckAt`.
 *   'revoked' — `invalid_grant` o sin refresh token: la deja `expired`.
 *   'error'   — otra falla (red, 5xx): no se sabe nada; no cambia el estado.
 */
async function verifyAuthorization(integration) {
  if (!integration.refreshToken) {
    await prisma.projectIntegration.update({ where: { id: integration.id }, data: { status: 'expired' } })
      .catch(err => console.error('[TokenRefresh] Error al marcar integración como expirada:', err.message))
    return 'revoked'
  }
  const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET)
  try {
    client.setCredentials({ refresh_token: decrypt(integration.refreshToken) })
    const { credentials } = await client.refreshAccessToken()
    await prisma.projectIntegration.update({
      where: { id: integration.id },
      data: {
        accessToken:     encrypt(credentials.access_token),
        expiresAt:       credentials.expiry_date ? new Date(credentials.expiry_date) : null,
        status:          'active',
        lastAuthCheckAt: new Date(),
      },
    })
    return 'ok'
  } catch (err) {
    const isInvalidGrant = err.message?.includes('invalid_grant') || err.response?.data?.error === 'invalid_grant'
    if (isInvalidGrant) {
      await prisma.projectIntegration.update({ where: { id: integration.id }, data: { status: 'expired' } })
        .catch(e => console.error('[TokenRefresh] Error al marcar integración como expirada:', e.message))
      return 'revoked'
    }
    console.warn(`[TokenRefresh] No se pudo verificar la integración ${integration.id}: ${err.message}`)
    return 'error'
  }
}

module.exports = { getValidAccessToken, verifyAuthorization }
