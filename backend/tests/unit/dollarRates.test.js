jest.mock('axios', () => ({ get: jest.fn() }))
jest.mock('../../src/lib/prisma', () => ({
  exchangeRateMonth: { findMany: jest.fn(), createMany: jest.fn(), update: jest.fn() },
}))

const axios = require('axios')
const prisma = require('../../src/lib/prisma')
const { monthlyAverages, needsRefresh, isFinal, currentMonth, getMonthlyRates, _resetForTests } = require('../../src/lib/dollarRates')

const NOW = new Date('2026-12-20T15:00:00Z')
const HOUR = 60 * 60 * 1000

function row(month, average, over = {}) {
  return { id: month, kind: 'blue', month, average, days: 30, firstDate: `${month}-01`, lastDate: `${month}-30`, fetchedAt: new Date('2027-06-01T00:00:00Z'), ...over }
}

describe('monthlyAverages', () => {
  it('promedia la venta de los días de cada mes, a 2 decimales', () => {
    const out = monthlyAverages([
      { fecha: '2026-11-29', compra: 1, venta: 1600 },
      { fecha: '2026-11-30', compra: 1, venta: 1605 },
      { fecha: '2026-12-01', compra: 1, venta: 1000 },
      { fecha: '2026-12-02', compra: 1, venta: 1001 },
      { fecha: '2026-12-03', compra: 1, venta: 1001 },
    ])
    expect(out.get('2026-11')).toMatchObject({ days: 2, firstDate: '2026-11-29', lastDate: '2026-11-30' })
    expect(out.get('2026-11').average.toString()).toBe('1602.5')
    expect(out.get('2026-12').average.toString()).toBe('1000.67')
  })

  it('descarta renglones inválidos y no cuenta dos veces un día repetido', () => {
    const out = monthlyAverages([
      { fecha: '2026-12-01', venta: 1000 },
      { fecha: '2026-12-01', venta: 1200 }, // repetido: queda el último
      { fecha: '2026-12-02', venta: 0 },
      { fecha: '2026-12-03', venta: null },
      { fecha: 'ayer', venta: 5 },
      null,
    ])
    expect(out.get('2026-12')).toMatchObject({ days: 1 })
    expect(out.get('2026-12').average.toString()).toBe('1200')
    expect(monthlyAverages('no es una lista').size).toBe(0)
  })
})

describe('isFinal / needsRefresh', () => {
  it('un mes queda cerrado si se lo trajo 2 días después de terminar', () => {
    expect(isFinal(row('2026-11', '1', { fetchedAt: new Date('2026-12-03T00:00:00Z') }))).toBe(true)
    expect(isFinal(row('2026-11', '1', { fetchedAt: new Date('2026-12-01T10:00:00Z') }))).toBe(false)
    expect(isFinal(row('2026-12', '1', { fetchedAt: new Date('2027-01-03T00:00:00Z') }))).toBe(true) // diciembre → enero
  })

  it('el mes en curso es el de Buenos Aires', () => {
    expect(currentMonth(new Date('2027-01-01T02:00:00Z'))).toBe('2026-12')
    expect(currentMonth(new Date('2027-01-01T03:00:00Z'))).toBe('2027-01')
  })

  it('busca si falta un mes o si uno abierto tiene más de 6 horas; nunca por un mes futuro', () => {
    const closed = row('2026-11', '1600')
    const fresh = row('2026-12', '1675', { fetchedAt: new Date(NOW.getTime() - 2 * HOUR) })
    const stale = row('2026-12', '1675', { fetchedAt: new Date(NOW.getTime() - 7 * HOUR) })
    expect(needsRefresh(['2026-11', '2026-12'], new Map([['2026-11', closed], ['2026-12', fresh]]), NOW)).toBe(false)
    expect(needsRefresh(['2026-12'], new Map([['2026-12', stale]]), NOW)).toBe(true)
    expect(needsRefresh(['2026-10'], new Map(), NOW)).toBe(true)
    expect(needsRefresh(['2027-02'], new Map(), NOW)).toBe(false)
  })
})

describe('getMonthlyRates', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    _resetForTests()
  })

  it('con todo guardado y cerrado no va a la fuente', async () => {
    prisma.exchangeRateMonth.findMany.mockResolvedValue([row('2026-10', '1556.77'), row('2026-11', '1617')])
    const out = await getMonthlyRates(['2026-11', '2026-10', 'basura'], { now: new Date('2027-06-02T00:00:00Z') })
    expect(axios.get).not.toHaveBeenCalled()
    expect(out).toEqual({
      '2026-10': { rate: '1556.77', days: 30, from: '2026-10-01', to: '2026-10-30', partial: false, estimatedFrom: null },
      '2026-11': { rate: '1617', days: 30, from: '2026-11-01', to: '2026-11-30', partial: false, estimatedFrom: null },
    })
  })

  it('si falta un mes trae la serie, crea los nuevos y actualiza solo los abiertos', async () => {
    const closedNov = row('2026-11', '1617', { fetchedAt: new Date('2026-12-05T00:00:00Z') })
    const staleDec = row('2026-12', '1600', { days: 10, fetchedAt: new Date(NOW.getTime() - 7 * HOUR) })
    axios.get.mockResolvedValue({ data: [
      { fecha: '2026-10-01', venta: 1500 },
      { fecha: '2026-11-01', venta: 9999 }, // cerrado: no se pisa
      { fecha: '2026-12-01', venta: 1670 },
      { fecha: '2026-12-19', venta: 1690 },
    ] })
    prisma.exchangeRateMonth.findMany
      .mockResolvedValueOnce([closedNov, staleDec]) // lectura inicial
      .mockResolvedValueOnce([closedNov, staleDec]) // dentro del refresco
      .mockResolvedValueOnce([row('2026-10', '1500', { fetchedAt: NOW }), closedNov, row('2026-12', '1680', { fetchedAt: NOW, days: 2, lastDate: '2026-12-19' })])

    const out = await getMonthlyRates(['2026-10', '2026-12'], { now: NOW })

    expect(axios.get).toHaveBeenCalledTimes(1)
    expect(prisma.exchangeRateMonth.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ kind: 'blue', month: '2026-10', average: '1500', days: 1 })],
      skipDuplicates: true,
    })
    expect(prisma.exchangeRateMonth.update).toHaveBeenCalledTimes(1)
    expect(prisma.exchangeRateMonth.update).toHaveBeenCalledWith({ where: { id: '2026-12' }, data: expect.objectContaining({ average: '1680', days: 2 }) })
    expect(out['2026-12']).toMatchObject({ rate: '1680', partial: true, to: '2026-12-19' })
    expect(out['2026-10']).toMatchObject({ rate: '1500', partial: false })
  })

  it('si la fuente falla devuelve lo guardado y no reintenta enseguida', async () => {
    axios.get.mockRejectedValue(new Error('timeout'))
    const stale = row('2026-12', '1675', { fetchedAt: new Date(NOW.getTime() - 7 * HOUR) })
    prisma.exchangeRateMonth.findMany.mockResolvedValue([stale])
    jest.spyOn(console, 'error').mockImplementation(() => {})

    expect(await getMonthlyRates(['2026-12'], { now: NOW })).toMatchObject({ '2026-12': { rate: '1675' } })
    await getMonthlyRates(['2026-12'], { now: new Date(NOW.getTime() + 60 * 1000) })
    expect(axios.get).toHaveBeenCalledTimes(1)
    await getMonthlyRates(['2026-12'], { now: new Date(NOW.getTime() + 11 * 60 * 1000) })
    expect(axios.get).toHaveBeenCalledTimes(2)
    console.error.mockRestore()
  })

  it('un mes posterior a la serie usa el último promedio y lo dice; uno anterior no aparece', async () => {
    prisma.exchangeRateMonth.findMany.mockResolvedValue([row('2026-12', '1675', { fetchedAt: NOW, lastDate: '2026-12-19' })])
    const out = await getMonthlyRates(['2027-01', '2005-01'], { now: NOW })
    expect(out).toEqual({ '2027-01': expect.objectContaining({ rate: '1675', estimatedFrom: '2026-12', partial: false }) })
  })
})
