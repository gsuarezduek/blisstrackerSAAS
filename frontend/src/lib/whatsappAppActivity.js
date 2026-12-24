import { dateInTz } from '../utils/todayInTz'

// Recordatorio de abrir la app de WhatsApp Business en un número con Coexistence.
// Meta corta la conexión con la API si el celular pasa ~14 días sin abrir la app.
// Espejo de backend/src/services/whatsappAppActivity.service.js: mismos umbrales y
// la misma cuenta en días calendario de la zona del workspace (si cambia uno,
// cambiar el otro). El backend avisa en la campana y por mail; esto decide el
// banner de la bandeja.

export const REMINDER_DAYS = [10, 12]
export const META_CUTOFF_DAYS = 14

const DAY = 24 * 60 * 60 * 1000

/** Días calendario entre `from` y `now` en la zona `tz`. */
export function calendarDaysSince(from, now = new Date(), tz) {
  const a = Date.parse(`${dateInTz(new Date(from), tz)}T00:00:00Z`)
  const b = Date.parse(`${dateInTz(now, tz)}T00:00:00Z`)
  return Math.round((b - a) / DAY)
}

/**
 * Qué mostrar para una cuenta (`health` de la bandeja): null si no hay nada que
 * avisar, o { days, stage, daysLeft } con stage 1 (ámbar) o 2 (rojo).
 */
export function appInactivityStatus(health, now = new Date(), tz) {
  if (!health?.coexistence || !health.lastAppActivityAt) return null
  // Si Meta ya lo desconectó, el aviso que importa es ese.
  if (health.webhookHealth === 'disconnected') return null
  const days = calendarDaysSince(health.lastAppActivityAt, now, tz)
  const stage = days >= REMINDER_DAYS[1] ? 2 : days >= REMINDER_DAYS[0] ? 1 : 0
  if (!stage) return null
  return { days, stage, daysLeft: META_CUTOFF_DAYS - days }
}
