const { parseFollowupDays, followupConfigOf, nextFollowup } = require('../../src/lib/proposalFollowup')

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
  it('viene apagado, con 7 y 14 días', () => {
    expect(followupConfigOf({})).toEqual({ enabled: false, days: [7, 14] })
    expect(followupConfigOf({ salesProposalFollowup: {} })).toEqual({ enabled: false, days: [7, 14] })
  })
  it('respeta lo guardado y tolera días rotos', () => {
    expect(followupConfigOf({ salesProposalFollowup: { enabled: true, days: [10] } })).toEqual({ enabled: true, days: [10] })
    expect(followupConfigOf({ salesProposalFollowup: { enabled: true, days: 'x' } })).toEqual({ enabled: true, days: [7, 14] })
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
