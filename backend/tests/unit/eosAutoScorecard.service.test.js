jest.mock('../../src/lib/prisma', () => ({
  workspace:          { findUnique: jest.fn() },
  workspaceMember:    { findMany: jest.fn(), findFirst: jest.fn() },
  userLogin:          { findMany: jest.fn() },
  vacationRequest:    { findMany: jest.fn() },
  task:               { findMany: jest.fn() },
  proposal:           { findMany: jest.fn() },
  financeItem:        { findMany: jest.fn() },
  financeMovement:    { findMany: jest.fn() },
  project:            { findMany: jest.fn() },
  rrhhMetricSnapshot: { findMany: jest.fn() },
  eOSTodo:            { findMany: jest.fn() },
  eOSStrike:          { findMany: jest.fn() },
  monthlyReport:      { findMany: jest.fn(), findFirst: jest.fn() },
  marketingObjective: { findMany: jest.fn(), findFirst: jest.fn() },
  instagramSnapshot:  { findMany: jest.fn(), findFirst: jest.fn() },
  tikTokSnapshot:     { findMany: jest.fn(), findFirst: jest.fn() },
  linkedinSnapshot:   { findMany: jest.fn(), findFirst: jest.fn() },
}))

// Estos tests fueron escritos asumiendo "hoy = junio 2026" (qué meses están cerrados, qué
// semana es la actual). El servicio lee "hoy" SOLO vía todayString() (todo lo demás usa
// fechas explícitas), así que fijándolo acá los asserts de "mes en curso" quedan estables
// y no se rompen cuando pasa el tiempo real.
jest.mock('../../src/utils/dates', () => ({ todayString: () => '2026-06-15' }))

const prisma = require('../../src/lib/prisma')
const { computeAutoScorecardYear, computeCurrentMonthStatus, isoWeekPeriodOf } = require('../../src/services/eosAutoScorecard.service')

const TZ = 'America/Argentina/Buenos_Aires' // UTC-3

// Genera logins (uno por usuario por día) para que esos días superen el >50% y sean "laborables".
// Las horas disponibles de la ocupación solo se asignan en días laborables, así que los tests de
// ocupación necesitan que el equipo "haya ingresado" esos días.
function loginsFor(userIds, days, time = '09:00') {
  return days.flatMap(d => userIds.map(uid => ({ userId: uid, loginAt: `${d}T${time}:00-03:00` })))
}
// Días hábiles (lun-vie) YYYY-MM-DD de un mes (year, month 1-12).
function weekdaysIn(year, month) {
  const days = []
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
  for (let d = 1; d <= last; d++) {
    const dow = new Date(Date.UTC(year, month - 1, d)).getUTCDay()
    if (dow !== 0 && dow !== 6) days.push(`${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`)
  }
  return days
}
// Lun-vie de la semana ISO W10 de 2026 (2026-03-02..06).
const W10_WEEKDAYS = ['2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05', '2026-03-06']

function resetAll() {
  Object.values(prisma).forEach(model => Object.values(model).forEach(fn => fn.mockReset()))
  // defaults
  prisma.workspace.findUnique.mockResolvedValue({ attendanceTrackingEnabled: true, lateToleranceMins: 0 })
  prisma.workspaceMember.findMany.mockResolvedValue([])
  prisma.userLogin.findMany.mockResolvedValue([])
  prisma.vacationRequest.findMany.mockResolvedValue([])
  prisma.task.findMany.mockResolvedValue([])
  prisma.proposal.findMany.mockResolvedValue([])
  prisma.financeItem.findMany.mockResolvedValue([])
  prisma.financeMovement.findMany.mockResolvedValue([])
  prisma.project.findMany.mockResolvedValue([])
  prisma.rrhhMetricSnapshot.findMany.mockResolvedValue([])
  prisma.eOSTodo.findMany.mockResolvedValue([])
  prisma.eOSStrike.findMany.mockResolvedValue([])
  prisma.monthlyReport.findMany.mockResolvedValue([])
  prisma.marketingObjective.findMany.mockResolvedValue([])
  prisma.instagramSnapshot.findMany.mockResolvedValue([])
  prisma.tikTokSnapshot.findMany.mockResolvedValue([])
  prisma.linkedinSnapshot.findMany.mockResolvedValue([])
  // findFirst (usados por computeCurrentMonthStatus) — por defecto "no hay fuente".
  prisma.workspaceMember.findFirst.mockResolvedValue(null)
  prisma.monthlyReport.findFirst.mockResolvedValue(null)
  prisma.marketingObjective.findFirst.mockResolvedValue(null)
  prisma.instagramSnapshot.findFirst.mockResolvedValue(null)
  prisma.tikTokSnapshot.findFirst.mockResolvedValue(null)
  prisma.linkedinSnapshot.findFirst.mockResolvedValue(null)
}

beforeEach(resetAll)

describe('isoWeekPeriodOf', () => {
  it('asigna la semana ISO correcta', () => {
    // 2026-03-02 es lunes de la semana ISO 10 de 2026
    expect(isoWeekPeriodOf('2026-03-02')).toBe('2026-W10')
    expect(isoWeekPeriodOf('2026-03-08')).toBe('2026-W10') // domingo misma semana
    expect(isoWeekPeriodOf('2026-03-09')).toBe('2026-W11')
  })
})

describe('computeAutoScorecardYear — tardanzas', () => {
  it('cuenta las llegadas tarde de la semana y arma el top 3 (días, desempata minutos)', async () => {
    prisma.workspaceMember.findMany.mockResolvedValue([
      { userId: 1, workStartTime: '09:00', workEndTime: '17:00', user: { name: 'Ana Lopez', avatar: 'a.png' } },
      { userId: 2, workStartTime: '09:00', workEndTime: '17:00', user: { name: 'Beto Ruiz', avatar: 'b.png' } },
    ])
    prisma.userLogin.findMany.mockResolvedValue([
      // Ana: 2 días tarde (lun +30, mar +10) → 2 días, 40 min
      { userId: 1, loginAt: '2026-03-02T09:30:00-03:00' },
      { userId: 1, loginAt: '2026-03-03T09:10:00-03:00' },
      // Beto: 1 día tarde (lun +50)
      { userId: 2, loginAt: '2026-03-02T09:50:00-03:00' },
      // Beto: martes en horario (no cuenta)
      { userId: 2, loginAt: '2026-03-03T08:55:00-03:00' },
    ])

    const out = await computeAutoScorecardYear(1, TZ, 2026, ['tardanzas'])
    const wk = out.tardanzas['2026-W10']
    expect(wk.value).toBe(3) // 2 (Ana) + 1 (Beto)
    expect(wk.top3.map(p => p.userId)).toEqual([1, 2]) // Ana primero: más días
    expect(wk.top3[0]).toMatchObject({ userId: 1, lateDays: 2, lateMins: 40 })
    expect(wk.top3[1]).toMatchObject({ userId: 2, lateDays: 1, lateMins: 50 })
  })

  it('respeta la tolerancia', async () => {
    prisma.workspace.findUnique.mockResolvedValue({ attendanceTrackingEnabled: true, lateToleranceMins: 15 })
    prisma.workspaceMember.findMany.mockResolvedValue([
      { userId: 1, workStartTime: '09:00', workEndTime: '17:00', user: { name: 'Ana', avatar: 'a.png' } },
    ])
    prisma.userLogin.findMany.mockResolvedValue([
      { userId: 1, loginAt: '2026-03-02T09:10:00-03:00' }, // +10, dentro de tolerancia 15 → no tarde
      { userId: 1, loginAt: '2026-03-03T09:20:00-03:00' }, // +20 → tarde por 5
    ])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['tardanzas'])
    expect(out.tardanzas['2026-W10'].value).toBe(1)
    expect(out.tardanzas['2026-W10'].top3[0]).toMatchObject({ lateDays: 1, lateMins: 5 })
  })

  it('no calcula tardanzas si el seguimiento de horarios está apagado', async () => {
    prisma.workspace.findUnique.mockResolvedValue({ attendanceTrackingEnabled: false, lateToleranceMins: 0 })
    prisma.workspaceMember.findMany.mockResolvedValue([
      { userId: 1, workStartTime: '09:00', workEndTime: '17:00', user: { name: 'Ana', avatar: 'a.png' } },
    ])
    prisma.userLogin.findMany.mockResolvedValue([{ userId: 1, loginAt: '2026-03-02T11:00:00-03:00' }])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['tardanzas'])
    expect(Object.keys(out.tardanzas)).toHaveLength(0)
  })
})

describe('computeAutoScorecardYear — ocupación', () => {
  it('pondera horas trabajadas sobre disponibles y rankea a los que menos aprovecharon', async () => {
    prisma.workspaceMember.findMany.mockResolvedValue([
      { userId: 1, workStartTime: '09:00', workEndTime: '17:00', user: { name: 'Ana', avatar: 'a.png' } }, // 8h/día
      { userId: 2, workStartTime: '09:00', workEndTime: '13:00', user: { name: 'Beto', avatar: 'b.png' } }, // 4h/día
    ])
    // Semana W10 (2026-03-02..08): 5 días laborables (todo el equipo ingresa lun-vie).
    //   Ana disponible = 5×8h = 40h. Beto disponible = 5×4h = 20h. Total = 60h.
    //   Ana trabaja 20h, Beto trabaja 5h → total 25h. Ocupación = 25/60 ≈ 42%.
    prisma.userLogin.findMany.mockResolvedValue(loginsFor([1, 2], W10_WEEKDAYS))
    prisma.task.findMany.mockResolvedValue([
      { userId: 1, completedAt: '2026-03-02T12:00:00-03:00', startedAt: '2026-03-02T02:00:00-03:00', pausedMinutes: 0, minutesOverride: 1200 }, // 20h (override)
      { userId: 2, completedAt: '2026-03-03T12:00:00-03:00', startedAt: '2026-03-03T07:00:00-03:00', pausedMinutes: 0, minutesOverride: 300 },  // 5h
    ])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['ocupacion'])
    const wk = out.ocupacion['2026-W10']
    expect(wk.value).toBe(42) // round(25/60*100)
    // Beto aprovechó 5/20 = 25%, Ana 20/40 = 50% → Beto primero (menos)
    expect(wk.top3[0]).toMatchObject({ userId: 2, util: 25, registeredHours: 5, availableHours: 20 })
    expect(wk.top3[1]).toMatchObject({ userId: 1, util: 50, registeredHours: 20, availableHours: 40 })
  })

  it('el tiempo de los agentes de IA NO mueve la ocupación, pero se informa al lado', async () => {
    // La ocupación es una métrica de evaluación de personas: si sumara el tiempo de los
    // agentes podría pasar el 100% sin que nadie haya trabajado más. Va como referencia.
    prisma.workspaceMember.findMany.mockResolvedValue([
      { userId: 1, workStartTime: '09:00', workEndTime: '17:00', user: { name: 'Ana', avatar: 'a.png' } },
      { userId: 2, workStartTime: '09:00', workEndTime: '13:00', user: { name: 'Beto', avatar: 'b.png' } },
    ])
    prisma.userLogin.findMany.mockResolvedValue(loginsFor([1, 2], W10_WEEKDAYS))
    prisma.task.findMany.mockResolvedValue([
      { userId: 1, completedAt: '2026-03-02T12:00:00-03:00', startedAt: '2026-03-02T02:00:00-03:00', pausedMinutes: 0, minutesOverride: 1200, isAgentTask: false },
      { userId: 2, completedAt: '2026-03-03T12:00:00-03:00', startedAt: '2026-03-03T07:00:00-03:00', pausedMinutes: 0, minutesOverride: 300,  isAgentTask: false },
      // 10h de un agente de Ana, el mismo período:
      { userId: 1, completedAt: '2026-03-04T12:00:00-03:00', startedAt: '2026-03-04T02:00:00-03:00', pausedMinutes: 0, minutesOverride: 600, isAgentTask: true },
    ])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['ocupacion'])
    const wk = out.ocupacion['2026-W10']
    expect(wk.value).toBe(42)                 // ← idéntico al test de arriba
    expect(wk.agentMinutes).toBe(600)         // la referencia, aparte
    const ana = wk.top3.find(p => p.userId === 1)
    expect(ana).toMatchObject({ registeredHours: 20, agentHours: 10 })
  })

  it('descuenta días de licencia de las horas disponibles', async () => {
    prisma.workspaceMember.findMany.mockResolvedValue([
      { userId: 1, workStartTime: '09:00', workEndTime: '17:00', user: { name: 'Ana', avatar: 'a.png' } },
    ])
    // Licencia lun+mar de W10 → quedan 3 días laborables disponibles = 24h.
    prisma.userLogin.findMany.mockResolvedValue(loginsFor([1], W10_WEEKDAYS))
    prisma.vacationRequest.findMany.mockResolvedValue([
      { userId: 1, startDate: '2026-03-02', endDate: '2026-03-03' },
    ])
    prisma.task.findMany.mockResolvedValue([
      { userId: 1, completedAt: '2026-03-04T12:00:00-03:00', startedAt: '2026-03-04T00:00:00-03:00', pausedMinutes: 0, minutesOverride: 720 }, // 12h
    ])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['ocupacion'])
    const wk = out.ocupacion['2026-W10']
    expect(wk.top3[0]).toMatchObject({ userId: 1, availableHours: 24, registeredHours: 12, util: 50 })
    expect(wk.value).toBe(50)
  })

  it('ignora a quienes no tienen horario completo cargado', async () => {
    prisma.workspaceMember.findMany.mockResolvedValue([
      { userId: 1, workStartTime: '09:00', workEndTime: null, user: { name: 'SinFin', avatar: 'x.png' } },
      { userId: 2, workStartTime: null, workEndTime: null, user: { name: 'SinHorario', avatar: 'y.png' } },
    ])
    prisma.task.findMany.mockResolvedValue([
      { userId: 1, completedAt: '2026-03-02T12:00:00-03:00', startedAt: '2026-03-02T11:00:00-03:00', pausedMinutes: 0, minutesOverride: 60 },
    ])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['ocupacion'])
    expect(Object.keys(out.ocupacion)).toHaveLength(0) // nadie con jornada completa
  })
})

// Hoy (memoria) = 2026-06-18 → meses cerrados de 2026 = ene..may.
describe('computeAutoScorecardYear — mensuales (a mes vencido)', () => {
  it('delta_horas: ocupación ponderada del mes cerrado, por mes', async () => {
    prisma.workspaceMember.findMany.mockResolvedValue([
      { userId: 1, workStartTime: '09:00', workEndTime: '17:00', user: { name: 'Ana', avatar: 'a.png' } }, // 8h/día
    ])
    // Marzo 2026 tiene 22 días laborables (equipo ingresa lun-vie) → disponible = 22×8 = 176h. Trabaja 88h → 50%.
    prisma.userLogin.findMany.mockResolvedValue(loginsFor([1], weekdaysIn(2026, 3)))
    prisma.task.findMany.mockResolvedValue([
      { userId: 1, completedAt: '2026-03-10T12:00:00-03:00', startedAt: '2026-03-10T00:00:00-03:00', pausedMinutes: 0, minutesOverride: 5280 },
    ])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['delta_horas'])
    const m = out.delta_horas['2026-03']
    expect(m.value).toBe(50)
    expect(m.top3[0]).toMatchObject({ userId: 1, util: 50, registeredHours: 88, availableHours: 176 })
  })

  it('delta_horas: no incluye el mes en curso (junio)', async () => {
    prisma.workspaceMember.findMany.mockResolvedValue([
      { userId: 1, workStartTime: '09:00', workEndTime: '17:00', user: { name: 'Ana', avatar: 'a.png' } },
    ])
    prisma.task.findMany.mockResolvedValue([
      { userId: 1, completedAt: '2026-06-10T12:00:00-03:00', startedAt: '2026-06-10T08:00:00-03:00', pausedMinutes: 0, minutesOverride: 240 },
    ])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['delta_horas'])
    expect(out.delta_horas['2026-06']).toBeUndefined()
  })

  it('proyectos_nuevos: cuenta altas por mes de creación y lista los nombres', async () => {
    prisma.project.findMany.mockResolvedValue([
      { id: 1, name: 'Cliente A', createdAt: '2026-03-05T10:00:00-03:00' },
      { id: 2, name: 'Cliente B', createdAt: '2026-03-20T10:00:00-03:00' },
      { id: 3, name: 'Cliente C (junio)', createdAt: '2026-06-02T10:00:00-03:00' }, // mes en curso → excluido
    ])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['proyectos_nuevos'])
    expect(out.proyectos_nuevos['2026-03']).toMatchObject({ value: 2 })
    expect(out.proyectos_nuevos['2026-03'].top3.map(p => p.name)).toEqual(['Cliente A', 'Cliente B'])
    expect(out.proyectos_nuevos['2026-06']).toBeUndefined()
  })

  it('proyectos_perdidos: cuenta bajas por mes de lostAt', async () => {
    prisma.project.findMany.mockResolvedValue([
      { id: 1, name: 'Perdido X', lostAt: '2026-04-10T10:00:00-03:00' },
      { id: 2, name: 'Nunca perdido', lostAt: null },
    ])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['proyectos_perdidos'])
    expect(out.proyectos_perdidos['2026-04']).toMatchObject({ value: 1 })
    expect(out.proyectos_perdidos['2026-04'].top3[0].name).toBe('Perdido X')
  })

  it('eventos: un mes cerrado sin altas/bajas es 0, no "sin datos"', async () => {
    prisma.project.findMany.mockResolvedValue([]) // sin proyectos en ningún mes
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['proyectos_nuevos', 'proyectos_perdidos'])
    // Enero es un mes cerrado (today = 2026-06): debe valer 0, no quedar undefined.
    expect(out.proyectos_nuevos['2026-01']).toEqual({ value: 0, top3: [] })
    expect(out.proyectos_perdidos['2026-05']).toEqual({ value: 0, top3: [] })
    // El mes en curso (2026-06) no es cerrado: sigue sin entrada.
    expect(out.proyectos_nuevos['2026-06']).toBeUndefined()
  })

  it('equipo: lee activeMembers del histórico de RRHH por mes', async () => {
    prisma.rrhhMetricSnapshot.findMany.mockResolvedValue([
      { month: '2026-04', value: 7 },
      { month: '2026-05', value: 8 },
    ])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['equipo'])
    expect(out.equipo).toEqual({ '2026-04': { value: 7 }, '2026-05': { value: 8 } })
  })

  it('mensuales vacías para un año futuro (sin meses cerrados)', async () => {
    const out = await computeAutoScorecardYear(1, TZ, 2027, ['equipo', 'proyectos_nuevos'])
    expect(out.equipo).toEqual({})
    expect(out.proyectos_nuevos).toEqual({})
  })

  it('antiguedad y proyectos_por_persona: leen RRHH con un decimal', async () => {
    prisma.rrhhMetricSnapshot.findMany
      .mockResolvedValueOnce([{ month: '2026-04', value: 2.345 }]) // antiguedad (tenure)
      .mockResolvedValueOnce([{ month: '2026-04', value: 1.666 }]) // proyectos_por_persona
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['antiguedad', 'proyectos_por_persona'])
    expect(out.antiguedad['2026-04'].value).toBe(2.3)
    expect(out.proyectos_por_persona['2026-04'].value).toBe(1.7)
  })

  it('informes_entregados: cuenta informes generados por mes y lista proyectos', async () => {
    prisma.monthlyReport.findMany.mockResolvedValue([
      { month: '2026-04', project: { name: 'Cliente A' } },
      { month: '2026-04', project: { name: 'Cliente B' } },
      { month: '2026-05', project: { name: 'Cliente A' } },
    ])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['informes_entregados'])
    expect(out.informes_entregados['2026-04']).toMatchObject({ value: 2 })
    expect(out.informes_entregados['2026-04'].top3.map(p => p.name)).toEqual(['Cliente A', 'Cliente B'])
    expect(out.informes_entregados['2026-05'].value).toBe(1)
  })

  it('seguidores_nuevos: suma netos por red vs el mes anterior, desglose por red', async () => {
    // closedMonths 2026 = ene..may. Solo abril tiene base (marzo) + valor.
    prisma.instagramSnapshot.findMany.mockResolvedValue([
      { projectId: 1, month: '2026-03', followersCount: 100 },
      { projectId: 1, month: '2026-04', followersCount: 150 }, // +50
    ])
    prisma.linkedinSnapshot.findMany.mockResolvedValue([
      { projectId: 1, month: '2026-03', followersCount: 10 },
      { projectId: 1, month: '2026-04', followersCount: 30 },  // +20
    ])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['seguidores_nuevos'])
    expect(out.seguidores_nuevos['2026-04'].value).toBe(70)
    const byName = Object.fromEntries(out.seguidores_nuevos['2026-04'].top3.map(b => [b.name, b.value]))
    expect(byName).toEqual({ Instagram: 50, LinkedIn: 20 })
    // marzo no tiene base (febrero) → sin dato
    expect(out.seguidores_nuevos['2026-03']).toBeUndefined()
  })

  it('objetivos_cumplidos: vacío si el workspace no tiene objetivos', async () => {
    prisma.marketingObjective.findMany.mockResolvedValue([])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['objetivos_cumplidos'])
    expect(out.objetivos_cumplidos).toEqual({})
  })
})

describe('computeAutoScorecardYear — semanales nuevas', () => {
  it('tareas_completadas: cuenta completadas por semana y rankea por persona', async () => {
    prisma.workspaceMember.findMany.mockResolvedValue([
      { userId: 1, workStartTime: null, workEndTime: null, user: { name: 'Ana Lopez', avatar: 'a.png' } },
      { userId: 2, workStartTime: null, workEndTime: null, user: { name: 'Beto Ruiz', avatar: 'b.png' } },
    ])
    prisma.task.findMany.mockResolvedValue([
      { userId: 1, completedAt: '2026-03-02T12:00:00-03:00' },
      { userId: 1, completedAt: '2026-03-03T12:00:00-03:00' },
      { userId: 2, completedAt: '2026-03-04T12:00:00-03:00' },
    ])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['tareas_completadas'])
    const wk = out.tareas_completadas['2026-W10']
    expect(wk.value).toBe(3)
    expect(wk.top3[0]).toMatchObject({ userId: 1, count: 2 })
    expect(wk.top3[1]).toMatchObject({ userId: 2, count: 1 })
  })

  it('tareas_completadas_agentes: cuenta completadas por agente de IA, aparte del ranking de personas', async () => {
    prisma.task.findMany.mockResolvedValue([
      { completedAt: '2026-03-02T12:00:00-03:00', agent: { id: 1, label: 'grokbot' }, agentName: 'Ventas', minutesOverride: 60 },
      { completedAt: '2026-03-03T12:00:00-03:00', agent: { id: 1, label: 'grokbot' }, agentName: 'Ventas', minutesOverride: 30 },
      { completedAt: '2026-03-04T12:00:00-03:00', agent: { id: 1, label: 'grokbot' }, agentName: 'SEO', minutesOverride: 90 },
      { completedAt: '2026-03-05T12:00:00-03:00', agent: null, agentName: null, minutesOverride: 20 }, // token borrado
    ])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['tareas_completadas_agentes'])
    const wk = out.tareas_completadas_agentes['2026-W10']
    expect(wk.value).toBe(4)
    // Además del conteo, el tiempo que registraron (es trabajo facturable del proyecto).
    expect(wk.totalMinutes).toBe(200)
    // El ranking es por AGENTE: las tres tareas de grokbot van a una sola fila aunque se
    // haya autodeclarado con dos nombres distintos (`agentName`). Antes la clave era
    // `token|agentName` y el mismo agente competía consigo mismo en su propio ranking.
    expect(wk.top3[0]).toMatchObject({ name: 'grokbot', value: 3, minutes: 180 })
    expect(wk.top3[1]).toMatchObject({ name: 'Agente eliminado', value: 1, minutes: 20 })
    expect(wk.top3).toHaveLength(2)
  })

  it('propuestas_enviadas: cuenta propuestas generadas por semana y rankea por autor', async () => {
    prisma.workspaceMember.findMany.mockResolvedValue([
      { userId: 1, workStartTime: null, workEndTime: null, user: { name: 'Ana Lopez', avatar: 'a.png' } },
      { userId: 2, workStartTime: null, workEndTime: null, user: { name: 'Beto Ruiz', avatar: 'b.png' } },
    ])
    prisma.proposal.findMany.mockResolvedValue([
      { createdById: 1, createdAt: '2026-03-02T12:00:00-03:00' },
      { createdById: 1, createdAt: '2026-03-03T12:00:00-03:00' },
      { createdById: 2, createdAt: '2026-03-04T12:00:00-03:00' },
      { createdById: null, createdAt: '2026-03-05T12:00:00-03:00' }, // sin autor → cuenta pero no va al top 3
    ])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['propuestas_enviadas'])
    const wk = out.propuestas_enviadas['2026-W10']
    expect(wk.value).toBe(4)
    expect(wk.top3[0]).toMatchObject({ userId: 1, count: 2 })
    expect(wk.top3[1]).toMatchObject({ userId: 2, count: 1 })
  })

  it('todos_completados: cuenta to-dos done por semana y rankea por responsable', async () => {
    prisma.workspaceMember.findMany.mockResolvedValue([
      { userId: 1, workStartTime: null, workEndTime: null, user: { name: 'Ana', avatar: 'a.png' } },
      { userId: 2, workStartTime: null, workEndTime: null, user: { name: 'Beto', avatar: 'b.png' } },
    ])
    prisma.eOSTodo.findMany.mockResolvedValue([
      { week: '2026-W10', ownerId: 1 },
      { week: '2026-W10', ownerId: 1 },
      { week: '2026-W10', ownerId: 2 },
      { week: '2026-W11', ownerId: null }, // sin responsable → cuenta pero no va al top 3
      { week: '2025-W10', ownerId: 1 },    // otro año → excluido
    ])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['todos_completados'])
    expect(out.todos_completados['2026-W10'].value).toBe(3)
    expect(out.todos_completados['2026-W10'].top3[0]).toMatchObject({ userId: 1, done: 2 })
    expect(out.todos_completados['2026-W11'].value).toBe(1)
    expect(out.todos_completados['2026-W11'].top3).toHaveLength(0)
    expect(out.todos_completados['2025-W10']).toBeUndefined()
  })

  it('faltas: acumula personas con ≥1 strike al cierre de cada semana (stock)', async () => {
    // Ana recibe 2 faltas en W10 (una el lun, otra el mié); Beto 1 en W11.
    prisma.eOSStrike.findMany.mockResolvedValue([
      { userId: 1, createdAt: new Date('2026-03-02T10:00:00-03:00'), user: { name: 'Ana Lopez', avatar: 'a.png' } },
      { userId: 1, createdAt: new Date('2026-03-04T10:00:00-03:00'), user: { name: 'Ana Lopez', avatar: 'a.png' } },
      { userId: 2, createdAt: new Date('2026-03-11T10:00:00-03:00'), user: { name: 'Beto Ruiz', avatar: 'b.png' } },
    ])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['faltas'])
    // W10: solo Ana tiene faltas → 1 persona, con 2 strikes.
    expect(out.faltas['2026-W10']).toMatchObject({ value: 1 })
    expect(out.faltas['2026-W10'].top3[0]).toMatchObject({ userId: 1, strikes: 2 })
    // W11: se acumula Beto → 2 personas (stock, no se reinicia).
    expect(out.faltas['2026-W11'].value).toBe(2)
    // Antes de la primera falta (W09) no hay entrada.
    expect(out.faltas['2026-W09']).toBeUndefined()
  })

  it('faltas: una falta levantada o vencida deja de contar desde ese momento, no antes', async () => {
    // Ana: falta en W10, levantada en W12. Beto: falta en W10 que vence en W11.
    prisma.eOSStrike.findMany.mockResolvedValue([
      { userId: 1, createdAt: new Date('2026-03-02T10:00:00-03:00'), liftedAt: new Date('2026-03-17T10:00:00-03:00'), expiresAt: null, user: { name: 'Ana Lopez' } },
      { userId: 2, createdAt: new Date('2026-03-03T10:00:00-03:00'), liftedAt: null, expiresAt: new Date('2026-03-10T10:00:00-03:00'), user: { name: 'Beto Ruiz' } },
    ])
    const out = await computeAutoScorecardYear(1, TZ, 2026, ['faltas'])
    expect(out.faltas['2026-W10'].value).toBe(2) // las dos vigentes
    expect(out.faltas['2026-W11'].value).toBe(1) // la de Beto venció
    expect(out.faltas['2026-W11'].top3[0]).toMatchObject({ userId: 1 })
    expect(out.faltas['2026-W12']).toBeUndefined() // la de Ana se levantó
  })

  it('faltas: solo cuenta a los miembros activos del workspace', async () => {
    await computeAutoScorecardYear(1, TZ, 2026, ['faltas'])
    expect(prisma.eOSStrike.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { workspaceId: 1, user: { workspaceMembers: { some: { workspaceId: 1, active: true } } } },
    }))
  })
})

// "Hoy" = lunes 2026-06-15 (W25).
describe('computeAutoScorecardYear — atrasos', () => {
  beforeEach(resetAll)
  const due = (userId, dueDate, extra = {}) => ({ userId, dueDate, status: 'PENDING', completedAt: null, user: { name: `P${userId}`, avatar: null }, ...extra })

  it('cuenta lo vencido en la semana de su fecha límite; a tiempo o bloqueada no cuenta', async () => {
    prisma.task.findMany.mockResolvedValue([
      due(1, '2026-06-09'),                                                                    // sigue abierta
      due(1, '2026-06-10', { status: 'COMPLETED', completedAt: '2026-06-11T12:00:00-03:00' }), // un día tarde
      due(2, '2026-06-10', { status: 'COMPLETED', completedAt: '2026-06-10T23:30:00-03:00' }), // a tiempo (ya es 11 en UTC)
      due(2, '2026-06-11', { status: 'BLOCKED' }),
      due(3, '2026-06-12'),
    ])
    const { atrasos } = await computeAutoScorecardYear(1, TZ, 2026, ['atrasos'])
    expect(atrasos).toEqual({
      '2026-W24': { value: 3, top3: [expect.objectContaining({ userId: 1, count: 2 }), expect.objectContaining({ userId: 3, count: 1 })] },
    })
  })

  it('semana con vencimientos y todo a tiempo es 0; sin vencimientos queda vacía', async () => {
    prisma.task.findMany.mockResolvedValue([due(1, '2026-06-03', { status: 'COMPLETED', completedAt: '2026-06-02T12:00:00-03:00' })])
    const { atrasos } = await computeAutoScorecardYear(1, TZ, 2026, ['atrasos'])
    expect(atrasos).toEqual({ '2026-W23': { value: 0, top3: [] } })
  })

  it('lo que vence hoy todavía está a tiempo, y las tareas de agentes no cuentan', async () => {
    await computeAutoScorecardYear(1, TZ, 2026, ['atrasos'])
    expect(prisma.task.findMany.mock.calls[0][0].where).toMatchObject({ dueDate: { lte: '2026-06-14' }, isAgentTask: false })
  })
})

describe('computeAutoScorecardYear — clientes_deuda_30', () => {
  beforeEach(resetAll)
  const day = d => new Date(`${d}T12:00:00Z`)
  const invoice = (id, issueDate, dueDate, extra = {}) => ({
    id, relatedInvoiceId: null, kind: 'invoice', arcaStatus: null, currency: 'ARS', amount: '100',
    issueDate: day(issueDate), dueDate: day(dueDate), collections: [], corrections: [], ...extra,
  })

  it('cuenta desde el día 31 de vencida y deja de contar cuando se cobra, sin reescribir las semanas viejas', async () => {
    prisma.financeItem.findMany.mockResolvedValue([{
      id: 1, name: 'Acme',
      // Vence el 1/4: el domingo 3/5 (W18) lleva 32 días. Se cobra el 20/5 (W21).
      invoices: [invoice(10, '2026-03-20', '2026-04-01', { collections: [{ amount: '100', date: day('2026-05-20') }] })],
    }])
    const { clientes_deuda_30: r } = await computeAutoScorecardYear(1, TZ, 2026, ['clientes_deuda_30'])
    expect(r['2026-W11']).toBeUndefined() // antes de la primera factura
    expect(r['2026-W12']).toEqual({ value: 0, top3: [] })
    expect(r['2026-W17'].value).toBe(0)   // 26/4: 25 días
    expect(r['2026-W18']).toEqual({ value: 1, top3: [{ name: 'Acme', amounts: [{ currency: 'ARS', amount: 100 }] }] })
    expect(r['2026-W20'].value).toBe(1)
    expect(r['2026-W21'].value).toBe(0)
    expect(r['2026-W25'].value).toBe(0)   // semana en curso, a hoy
    expect(r['2026-W26']).toBeUndefined()
  })

  it('un cliente con deuda en dos monedas es uno solo, y los cobros a cuenta descuentan', async () => {
    prisma.financeItem.findMany.mockResolvedValue([
      { id: 1, name: 'Acme', invoices: [invoice(10, '2026-01-05', '2026-01-10'), invoice(11, '2026-01-05', '2026-01-10', { currency: 'USD' })] },
      { id: 2, name: 'Beta', invoices: [invoice(12, '2026-01-05', '2026-01-10')] },
    ])
    prisma.financeMovement.findMany.mockResolvedValue([{ itemId: 2, amount: '100', withholdingAmount: null, date: day('2026-06-01'), account: { currency: 'ARS' } }])
    const { clientes_deuda_30: r } = await computeAutoScorecardYear(1, TZ, 2026, ['clientes_deuda_30'])
    expect(r['2026-W22'].value).toBe(2)
    expect(r['2026-W24']).toEqual({ value: 1, top3: [{ name: 'Acme', amounts: [{ currency: 'ARS', amount: 100 }, { currency: 'USD', amount: 100 }] }] })
  })

  it('sin facturas cargadas queda vacía, no en 0', async () => {
    const { clientes_deuda_30: r } = await computeAutoScorecardYear(1, TZ, 2026, ['clientes_deuda_30'])
    expect(r).toEqual({})
  })
})

describe('computeCurrentMonthStatus', () => {
  it('ignora las métricas semanales', async () => {
    const out = await computeCurrentMonthStatus(1, TZ, ['tardanzas', 'ocupacion'])
    expect(out).toEqual({})
  })

  it('RRHH: collecting si existe snapshot del mes en curso, not_saving si no', async () => {
    // Solo activeMembers (equipo) tiene snapshot de este mes.
    prisma.rrhhMetricSnapshot.findMany.mockResolvedValue([{ metric: 'activeMembers' }])
    const out = await computeCurrentMonthStatus(1, TZ, ['equipo', 'antiguedad', 'proyectos_por_persona'])
    expect(out.equipo).toBe('collecting')
    expect(out.antiguedad).toBe('not_saving')
    expect(out.proyectos_por_persona).toBe('not_saving')
  })

  it('delta_horas: collecting solo si alguien tiene horario completo', async () => {
    prisma.workspaceMember.findFirst.mockResolvedValue({ userId: 1 })
    expect((await computeCurrentMonthStatus(1, TZ, ['delta_horas'])).delta_horas).toBe('collecting')
    prisma.workspaceMember.findFirst.mockResolvedValue(null)
    expect((await computeCurrentMonthStatus(1, TZ, ['delta_horas'])).delta_horas).toBe('not_saving')
  })

  it('eventos siempre collecting (no dependen de configuración)', async () => {
    const out = await computeCurrentMonthStatus(1, TZ, ['proyectos_nuevos', 'proyectos_perdidos'])
    expect(out).toEqual({ proyectos_nuevos: 'collecting', proyectos_perdidos: 'collecting' })
  })

  it('marketing: collecting si existe la fuente (snapshot/informe/objetivo)', async () => {
    prisma.tikTokSnapshot.findFirst.mockResolvedValue({ id: 9 }) // hay una red con datos
    prisma.monthlyReport.findFirst.mockResolvedValue(null)
    prisma.marketingObjective.findFirst.mockResolvedValue({ id: 3 })
    const out = await computeCurrentMonthStatus(1, TZ, ['seguidores_nuevos', 'informes_entregados', 'objetivos_cumplidos'])
    expect(out.seguidores_nuevos).toBe('collecting')
    expect(out.informes_entregados).toBe('not_saving')
    expect(out.objetivos_cumplidos).toBe('collecting')
  })
})
