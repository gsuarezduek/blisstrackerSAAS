import api from '../api/client'

// Confirm de "desconectar" para todo lo de Google (GA4, Search Console, Ads,
// YouTube y Google Calendar). Todas comparten un solo permiso de Google por cuenta:
// el backend revoca el acceso en Google solo cuando se suelta la última conexión de
// esa cuenta (backend/src/services/googleRevoke.service.js). El confirm dice cuál de
// los dos casos es, y para YouTube, cuándo se borran sus métricas.

export const GOOGLE_PERMISSIONS_URL = 'https://myaccount.google.com/permissions'

const isGoogleType = type => typeof type === 'string' && type.startsWith('google_')

function fmtDate(iso) {
  return new Date(iso).toLocaleDateString('es-AR', { day: 'numeric', month: 'long' })
}

/**
 * Arma el texto del confirm.
 * @param {string} question  — la pregunta de siempre ("¿Desconectar …?")
 * @param {object|null} preview — { stillConnectedIn: string[], unknownAccount, youtubePurgeAfter? } | null si no se pudo pedir
 */
export function buildGoogleDisconnectText(question, preview) {
  const parts = [question]
  if (preview?.youtubePurgeAfter) {
    parts.push(`Las métricas guardadas de YouTube de este proyecto se borran el ${fmtDate(preview.youtubePurgeAfter)}, también la sección YouTube de los informes ya generados. Si reconectás el mismo canal antes de esa fecha, no se pierde nada.`)
  }
  const list = preview?.stillConnectedIn || []
  if (list.length) {
    parts.push(`Esta cuenta de Google sigue conectada en: ${list.join(', ')}. Ahí va a seguir funcionando. Para quitarle el acceso a BlissTracker por completo, desconectá esas también o revocalo en ${GOOGLE_PERMISSIONS_URL}.`)
  } else if (preview && !preview.unknownAccount) {
    parts.push('Es la última conexión de esta cuenta de Google en BlissTracker: también le vamos a quitar el acceso en Google.')
  }
  return parts.join('\n\n')
}

/**
 * Pide al backend la vista previa y muestra el confirm. Si la vista previa falla,
 * igual pregunta (con el texto básico): no bloquear la desconexión por eso.
 * @returns {Promise<boolean>}
 */
export async function confirmGoogleDisconnect({ projectId, type, question }) {
  let preview = null
  if (isGoogleType(type)) {
    try {
      const { data } = await api.get(`/marketing/projects/${projectId}/integrations/${type}/disconnect-preview`)
      preview = data
    } catch { /* sin vista previa: confirm básico */ }
  }
  return window.confirm(buildGoogleDisconnectText(question, preview))
}

/** Lo mismo para el Google Calendar personal. */
export async function confirmCalendarDisconnect(question) {
  let preview = null
  try {
    const { data } = await api.get('/calendar/google/usage')
    preview = data
  } catch { /* sin vista previa: confirm básico */ }
  return window.confirm(buildGoogleDisconnectText(question, preview))
}
