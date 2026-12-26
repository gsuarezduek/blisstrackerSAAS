/**
 * Auditoría 8.2 / 8.3 — la cadena mensual registra cada paso y cada proyecto en
 * `JobRun`: lo hecho se saltea, lo fallido se reintenta hasta el tope, y un deploy en
 * plena cadena no deja proyectos sin procesar.
 */
jest.mock('../../src/lib/prisma', () => {
  // `jobRun` en memoria con la semántica de la clave única (job, period, scopeId).
  const rows = new Map()
  const k = ({ job, period, scopeId }) => `${job}|${period}|${scopeId}`
  const apply = (row, data) => {
    for (const [f, v] of Object.entries(data)) row[f] = (v && typeof v === 'object' && 'increment' in v) ? row[f] + v.increment : v
    return row
  }
  const matches = (r, where) => Object.entries(where).every(([f, cond]) => {
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      if ('not' in cond) return r[f] !== cond.not
      if ('in' in cond) return cond.in.includes(r[f])
      if ('lt' in cond) return r[f] < cond.lt
    }
    return r[f] === cond
  })
  return {
    _rows: rows,
    jobRun: {
      findUnique: jest.fn(async ({ where }) => { const r = rows.get(k(where.job_period_scopeId)); return r ? { ...r } : null }),
      upsert: jest.fn(async ({ where, create, update }) => {
        const key = k(where.job_period_scopeId)
        const r = rows.get(key)
        if (r) return { ...apply(r, update) }
        rows.set(key, { ...create }); return { ...create }
      }),
      update: jest.fn(async ({ where, data }) => ({ ...apply(rows.get(k(where.job_period_scopeId)), data) })),
      count: jest.fn(async ({ where }) => [...rows.values()].filter(r => matches(r, where)).length),
      findMany: jest.fn(async ({ where }) => [...rows.values()].filter(r => matches(r, where)).map(r => ({ ...r }))),
    },
  }
})

const prisma = require('../../src/lib/prisma')
const { runScope, runChain, chainHasPending, chainPeriod, MAX_ATTEMPTS } = require('../../src/lib/jobRuns')

const quiet = { log: () => {}, error: () => {} }
const P = '2026-11'

beforeEach(() => prisma._rows.clear())

// Un paso que recorre proyectos como los servicios reales: cada uno en runScope y
// en su propio try/catch, así una falla no corta el resto.
function projectStep(name, ids, work) {
  return async () => {
    for (const id of ids) {
      try { await runScope(name, P, id, () => work(id)) } catch { /* el servicio loguea y sigue */ }
    }
  }
}

describe('chainPeriod', () => {
  it('es el mes que se cierra, en la zona de Argentina', () => {
    expect(chainPeriod(new Date('2026-12-01T04:00:00Z'))).toBe('2026-11') // 01:00 ART del 1°
    expect(chainPeriod(new Date('2027-01-01T03:30:00Z'))).toBe('2026-12') // año nuevo
    expect(chainPeriod(new Date('2026-12-01T02:00:00Z'))).toBe('2026-10') // todavía 30/11 en ART
  })
})

describe('runScope', () => {
  it('lo hecho no se vuelve a correr', async () => {
    const fn = jest.fn().mockResolvedValue('ok')
    expect(await runScope('X', P, 1, fn)).toEqual({ skipped: false, result: 'ok' })
    expect(await runScope('X', P, 1, fn)).toEqual({ skipped: true, reason: 'done' })
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('lo fallido se reintenta hasta el tope y guarda el error', async () => {
    const fn = jest.fn().mockRejectedValue(new Error('API caída'))
    for (let i = 0; i < MAX_ATTEMPTS; i++) await expect(runScope('X', P, 1, fn)).rejects.toThrow('API caída')
    expect(await runScope('X', P, 1, fn)).toEqual({ skipped: true, reason: 'attempts' })
    expect(fn).toHaveBeenCalledTimes(MAX_ATTEMPTS)
    expect(prisma._rows.get(`X|${P}|1`)).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS, error: 'API caída' })
  })
})

describe('runChain', () => {
  it('un proyecto que falla deja el paso pendiente; la recuperación corre solo ese', async () => {
    let failsLeft = 1 // el proyecto 2 falla una sola vez
    const work = jest.fn(async (id) => { if (id === 2 && failsLeft-- > 0) throw new Error('timeout') })
    const chain = [['Snap', projectStep('Snap', [1, 2, 3], work)], ['Otro', async () => {}]]

    expect(await runChain(chain, { period: P, logger: quiet })).toEqual({ Snap: 'failed', Otro: 'done' })
    expect(await chainHasPending(chain, P)).toBe(true)

    work.mockClear()
    expect(await runChain(chain, { period: P, logger: quiet })).toEqual({ Snap: 'done', Otro: 'skipped' })
    expect(work.mock.calls.map(c => c[0])).toEqual([2])
    expect(await chainHasPending(chain, P)).toBe(false)
  })

  it('un proyecto que falla siempre no deja la cadena pendiente para siempre', async () => {
    const chain = [['Snap', projectStep('Snap', [1, 2], async (id) => { if (id === 2) throw new Error('roto') })]]
    for (let i = 0; i < MAX_ATTEMPTS + 2; i++) await runChain(chain, { period: P, logger: quiet })
    expect(prisma._rows.get(`Snap|${P}|2`).attempts).toBe(MAX_ATTEMPTS)
    expect(prisma._rows.get(`Snap|${P}|`).status).toBe('done')
    expect(await chainHasPending(chain, P)).toBe(false)
  })

  // "Listo cuando" de la Fase 8: un deploy en plena cadena no deja proyectos sin procesar.
  it('una corrida cortada por un deploy se retoma sin repetir ni perder proyectos', async () => {
    const processed = []
    let hang = true
    const work = (id) => {
      if (id === 2 && hang) return new Promise(() => {}) // el proceso muere acá
      processed.push(id)
    }
    const chain = [['Snap', projectStep('Snap', [1, 2, 3], async (id) => work(id))], ['Despues', async () => { processed.push('despues') }]]

    runChain(chain, { period: P, logger: quiet }) // primera instancia: queda colgada en el proyecto 2
    await new Promise(r => setImmediate(r))
    await new Promise(r => setImmediate(r))
    expect(processed).toEqual([1])
    expect(prisma._rows.get(`Snap|${P}|2`).status).toBe('running')

    hang = false // la instancia nueva del deploy, en la recuperación
    expect(await chainHasPending(chain, P)).toBe(true)
    await runChain(chain, { period: P, logger: quiet })
    expect(processed).toEqual([1, 2, 3, 'despues'])
    expect(await chainHasPending(chain, P)).toBe(false)
  })
})
