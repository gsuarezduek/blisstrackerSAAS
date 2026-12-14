// Cuántos días de vacaciones consume un rango "YYYY-MM-DD" (inclusive), según el
// criterio del workspace (`Workspace.vacationCalendarDays`):
//   - false (default): días hábiles, lun-vie (sin feriados).
//   - true: días corridos, todos los días del rango.
// Es lo que se descuenta del saldo al aprobar una licencia de tipo "vacaciones".
// Espejo en el frontend: `vacationDayCount` de pages/rrhh/approvals.jsx.
function countVacationDays(startDate, endDate, calendarDays = false) {
  const [sy, sm, sd] = startDate.split('-').map(Number)
  const [ey, em, ed] = endDate.split('-').map(Number)
  const start = new Date(sy, sm - 1, sd)
  const end   = new Date(ey, em - 1, ed)
  let count = 0
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const dow = d.getDay()
    if (calendarDays || (dow !== 0 && dow !== 6)) count++
  }
  return count
}

module.exports = { countVacationDays }
