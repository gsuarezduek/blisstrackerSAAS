// "Hoy" como "YYYY-MM-DD" en la zona horaria del workspace.
//
// `new Date().toISOString().slice(0, 10)` da la fecha en UTC: desde las 21:00 de
// Argentina ya es "mañana", y los formularios proponían esa fecha (un cobro cargado a
// la noche quedaba con el día siguiente). Todo "hoy" de un formulario sale de acá.
export const DEFAULT_TZ = 'America/Argentina/Buenos_Aires'

const formatters = new Map()
function formatterFor(tz) {
  if (!formatters.has(tz)) {
    formatters.set(tz, new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }))
  }
  return formatters.get(tz)
}

/** Fecha "YYYY-MM-DD" de `date` en la zona `tz` (una zona inválida o vacía cae en Argentina). */
export function dateInTz(date, tz) {
  try {
    return formatterFor(tz || DEFAULT_TZ).format(date)
  } catch {
    return formatterFor(DEFAULT_TZ).format(date)
  }
}

/** "Hoy" en la zona `tz` como "YYYY-MM-DD". */
export function todayInTz(tz, now = new Date()) {
  return dateInTz(now, tz)
}

/** Suma (o resta) meses a un "YYYY-MM-DD" sin pasar por la zona del navegador. */
export function addMonthsYMD(ymd, months) {
  const d = new Date(`${ymd}T12:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() + months)
  return d.toISOString().slice(0, 10)
}

/** Suma días a un "YYYY-MM-DD" sin pasar por la zona del navegador. */
export function addDaysYMD(ymd, days) {
  const d = new Date(`${ymd}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}
