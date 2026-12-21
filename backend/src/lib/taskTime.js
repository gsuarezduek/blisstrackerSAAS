// Tiempo trabajado de una tarea, en minutos. Era una fórmula aparte (sesiones sin
// tope) que usaba el tiempo real; desde la Fase 5 es la misma de todo el producto:
// `taskMins` de lib/timeMetrics.js (sesiones con tope de 10 h por sesión, la abierta
// cuenta hasta `now` si la tarea está en curso, y la duración editada manda en una
// completada). Se mantiene el nombre para no tocar a sus consumidores.
//
// La query debe incluir `sessions: SESSIONS_SELECT`, `status` y `minutesOverride`.
const { taskMins } = require('./timeMetrics')

function taskWorkedMinutes(task, now = Date.now()) {
  return taskMins(task, now)
}

module.exports = { taskWorkedMinutes }
