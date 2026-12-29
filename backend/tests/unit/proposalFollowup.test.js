const { parseFollowupDays, followupConfigOf, nextFollowup, closePlan } = require('../../src/lib/proposalFollowup')

describe('parseFollowupDays', () => {
  it('ordena y saca repetidos', () => {
    expect(parseFollowupDays([14, 7, 7])).toEqual([7, 14])
    expect(parseFollowupDays(['7', '14'])).toEqual([7, 14])
  })
  it.each([[[]], [null], ['7'], [[0]], [[91]], [[1.5]], [['x']], [[1, 2, 3, 4, 5, 6]]])('rechaza %j', input => {
    expect(parseFollowupDays(input)).toBeNull()
  })
})

describe('followupConfigOf', () => {
  it('viene apagado, con 7 y 14 días y cierre a los 30', () => {
    expect(followupConfigOf({})).toEqual({ enabled: false, days: [7, 14], closeDay: 30 })
    expect(followupConfigOf({ salesProposalFollowup: {} })).toEqual({ enabled: false, days: [7, 14], closeDay: 30 })
  })
  it('respeta lo guardado y tolera días rotos', () => {
    expect(followupConfigOf({ salesProposalFollowup: { enabled: true, days: [10] } })).toEqual({ enabled: true, days: [10], closeDay: 30 })
    expect(followupConfigOf({ salesProposalFollowup: { enabled: true, days: 'x' } })).toEqual({ enabled: true, days: [7, 14], closeDay: 30 })
  })
  it('el cierre: null lo apaga, y nunca cae pegado al último seguimiento', () => {
    const closeDay = c => followupConfigOf({ salesProposalFollowup: { enabled: true, ...c } }).closeDay
    expect(closeDay({ closeDay: null })).toBeNull()
    expect(closeDay({ closeDay: 45 })).toBe(45)
    expect(closeDay({ closeDay: 15 })).toBe(30)
    expect(closeDay({ days: [7, 60] })).toBe(67)
  })
})

describe('nextFollowup', () => {
  const days = [7, 14]
  it('el primero cae a los 7 días de enviada', () => {
    expect(nextFollowup({ days, startDate: '2026-12-29', today: '2026-12-29' })).toEqual({ day: 7, date: '2027-01-05' })
  })
  it('el segundo cae a los 14 desde el envío, no desde que se resolvió el primero', () => {
    expect(nextFollowup({ days, startDate: '2026-12-01', today: '2026-12-09', afterDay: 7 })).toEqual({ day: 14, date: '2026-12-15' })
  })
  it('si el primero se resolvió tarde, deja aire antes del segundo', () => {
    expect(nextFollowup({ days, startDate: '2026-12-01', today: '2026-12-20', afterDay: 7 })).toEqual({ day: 14, date: '2026-12-23' })
  })
  it('después del último no hay más', () => {
    expect(nextFollowup({ days, startDate: '2026-12-01', today: '2026-12-15', afterDay: 14 })).toBeNull()
  })
})

describe('closePlan', () => {
  const at = ymd => new Date(`${ymd}T12:00:00Z`)
  const config = { enabled: true, days: [7, 14], closeDay: 30 }
  // Enviada el 1/12: aviso el 28/12 (día 27) y cierre el 31/12.
  const plan = (today, over = {}, cfg = config) => closePlan({
    config: cfg, today, tz: 'America/Argentina/Buenos_Aires',
    lead: {
      status: 'propuesta', archived: false, proposalFollowupStartedAt: at('2026-12-01'), proposalRepliedAt: null,
      proposalCloseWarnedAt: null, proposalExtendedTo: null, actions: [], ...over,
    },
  })
  const done = ymd => ({ status: 'done', dueAt: at(ymd), doneAt: at(ymd), followupDay: 14 })
  const pending = (ymd, followupDay = null) => ({ status: 'pending', dueAt: at(ymd), doneAt: null, followupDay })

  it('avisa el día 27 y cierra el 30', () => {
    expect(plan('2026-12-27')).toEqual({ date: '2026-12-31', step: 'wait', waitingFor: null })
    expect(plan('2026-12-28')).toEqual({ date: '2026-12-31', step: 'warn', waitingFor: null })
    const proposalCloseWarnedAt = at('2026-12-28')
    expect(plan('2026-12-30', { proposalCloseWarnedAt }).step).toBe('hold')
    expect(plan('2026-12-31', { proposalCloseWarnedAt }).step).toBe('close')
  })

  it('nunca cierra sin avisar 3 días antes, aunque el plazo ya haya pasado', () => {
    expect(plan('2027-02-01')).toEqual({ date: '2027-02-04', step: 'warn', waitingFor: null })
    const proposalCloseWarnedAt = at('2027-02-01')
    expect(plan('2027-02-03', { proposalCloseWarnedAt }).step).toBe('hold')
    expect(plan('2027-02-04', { proposalCloseWarnedAt }).step).toBe('close')
  })

  it('un seguimiento vencido sin hacer avisa pero no deja cerrar', () => {
    const actions = [pending('2026-12-15', 14)]
    expect(plan('2026-12-28', { actions })).toMatchObject({ step: 'warn', waitingFor: 'followup' })
    expect(plan('2027-01-20', { actions, proposalCloseWarnedAt: at('2026-12-28') })).toMatchObject({ step: 'hold', waitingFor: 'followup' })
  })

  it('resolverlo tarde le deja una semana al cliente, con aviso nuevo', () => {
    const lead = { actions: [done('2027-01-20')], proposalCloseWarnedAt: at('2026-12-28') }
    expect(plan('2027-01-21', lead)).toEqual({ date: '2027-01-27', step: 'wait', waitingFor: null })
  })

  it('una acción para hoy o más adelante lo frena; una manual vencida, no', () => {
    expect(plan('2026-12-31', { actions: [pending('2026-12-31')] })).toMatchObject({ step: 'wait', waitingFor: 'action' })
    expect(plan('2026-12-31', { actions: [pending('2027-02-10')], proposalCloseWarnedAt: at('2026-12-28') })).toMatchObject({ step: 'wait', waitingFor: 'action' })
    expect(plan('2026-12-28', { actions: [pending('2026-12-10')] })).toMatchObject({ step: 'warn', waitingFor: null })
  })

  it('con más tiempo manda la fecha nueva', () => {
    expect(plan('2026-12-31', { proposalExtendedTo: at('2027-01-15') })).toEqual({ date: '2027-01-15', step: 'wait', waitingFor: null })
  })

  it('no hay cierre si está apagado, respondió, se archivó o salió de Propuesta', () => {
    expect(plan('2027-02-01', {}, { ...config, closeDay: null })).toBeNull()
    expect(plan('2027-02-01', {}, { ...config, enabled: false })).toBeNull()
    expect(plan('2027-02-01', { proposalRepliedAt: at('2026-12-05') })).toBeNull()
    expect(plan('2027-02-01', { archived: true })).toBeNull()
    expect(plan('2027-02-01', { status: 'reunion' })).toBeNull()
  })
})
