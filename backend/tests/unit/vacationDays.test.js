const { countVacationDays } = require('../../src/lib/vacationDays')

describe('countVacationDays', () => {
  // 2026-10-02 es viernes.
  it('cuenta días hábiles por default', () => {
    expect(countVacationDays('2026-10-02', '2026-10-06')).toBe(3)
    expect(countVacationDays('2026-10-03', '2026-10-04')).toBe(0) // sáb y dom
  })

  it('cuenta días corridos si se pide', () => {
    expect(countVacationDays('2026-10-02', '2026-10-06', true)).toBe(5)
    expect(countVacationDays('2026-10-05', '2026-10-11', true)).toBe(7) // una semana
    expect(countVacationDays('2026-10-05', '2026-10-05', true)).toBe(1)
  })

  it('cruza fin de mes', () => {
    expect(countVacationDays('2026-10-30', '2026-11-02', true)).toBe(4)
    expect(countVacationDays('2026-10-30', '2026-11-02')).toBe(2) // vie y lun
  })
})
