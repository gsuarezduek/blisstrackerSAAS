const { z } = require('zod')
const { tools } = require('../../src/mcp/toolCatalog')

// Tools de Finanzas por MCP (mcp/financeTools.js). Lo que tiene lógica propia: que
// ninguna escriba, los defaults de período, el recorte de las listas y los totales
// por moneda (sobre TODO lo encontrado, no sobre lo que entra en `limit`). Los
// endpoints y su control de acceso tienen sus propios tests.

const financeTools = tools.filter(t => t.name.startsWith('finanzas_'))
const byName = name => tools.find(t => t.name === name)
const parse = (name, args) => z.object(byName(name).inputSchema).safeParse(args)

// `script`: respuesta por path. Sin guión devuelve una lista vacía.
function fakeCall(script = {}) {
  const calls = []
  const call = async (method, path, opts = {}) => {
    calls.push({ method, path, query: opts.query, body: opts.body })
    return script[path] ?? { status: 200, data: [] }
  }
  return { call, calls }
}

beforeAll(() => { jest.useFakeTimers({ now: Date.parse('2026-12-29T15:00:00Z') }) })
afterAll(() => { jest.useRealTimers() })

describe('solo lectura', () => {
  // Argumentos mínimos de las que tienen parámetros obligatorios.
  const ARGS = {
    finanzas_customer_get: { customerId: 1 },
    finanzas_customer_ledger: { customerId: 1 },
    finanzas_dollar_rates: { months: ['2026-12'] },
  }

  it('hay tools de Finanzas', () => { expect(financeTools.length).toBeGreaterThan(0) })

  it.each(financeTools.map(t => [t.name, t]))('%s solo hace GET a /finanzas y sin body', async (name, tool) => {
    const { call, calls } = fakeCall()
    if (tool.run) await tool.run(ARGS[name] || {}, call)
    else calls.push(tool.request(ARGS[name] || {}))
    expect(calls.length).toBeGreaterThan(0)
    for (const c of calls) {
      expect(c.method).toBe('GET')
      expect(c.path).toMatch(/^\/finanzas\//)
      expect(c.body).toBeUndefined()
    }
  })

  it.each(financeTools.filter(t => t.run).map(t => [t.name, t]))('%s deja pasar un 403 tal cual', async (name, tool) => {
    const denied = { status: 403, data: { error: 'Sin acceso' } }
    expect(await tool.run(ARGS[name] || {}, async () => denied)).toBe(denied)
  })
})

describe('períodos', () => {
  it('por default, el mes en curso', async () => {
    const { call, calls } = fakeCall({ '/finanzas/summary/breakdown': { status: 200, data: { income: { total: '10' }, expense: { total: '4.5' } } } })
    const res = await byName('finanzas_summary').run({}, call)
    expect(calls[0].query.month).toBe('2026-12')
    expect(res.data.result).toBe('5.5')
    expect(byName('finanzas_balances').request({}).query).toEqual({ from: '2026-12-01', to: undefined })
  })

  it('la evolución cubre 12 meses y termina el último día del mes', () => {
    const tool = byName('finanzas_monthly_evolution')
    expect(tool.request({}).query).toMatchObject({ from: '2026-01-01', to: '2026-12-31' })
    expect(tool.request({ toMonth: '2027-02' }).query).toMatchObject({ from: '2026-03-01', to: '2027-02-28' })
  })

  it('movimientos: sin fechas el mes en curso; con una sola, no se inventa la otra', async () => {
    const { call, calls } = fakeCall()
    const tool = byName('finanzas_movements_list')
    expect((await tool.run({}, call)).data.period).toEqual({ from: '2026-12-01', to: '2026-12-31' })
    expect((await tool.run({ from: '2025-01-01' }, call)).data.period).toEqual({ from: '2025-01-01', to: null })
    expect(calls[1].query).toMatchObject({ from: '2025-01-01', to: undefined })
  })

  // El endpoint ignora una fecha inválida y devolvería todo el historial.
  it('rechaza fechas y meses que no existen', () => {
    expect(parse('finanzas_movements_list', { from: '2026-02-30' }).success).toBe(false)
    expect(parse('finanzas_movements_list', { from: '29/12/2026' }).success).toBe(false)
    expect(parse('finanzas_movements_list', { from: '2026-02-28' }).success).toBe(true)
    expect(parse('finanzas_summary', { month: '2026-13' }).success).toBe(false)
  })
})

describe('listas', () => {
  const mov = (id, over = {}) => ({
    id, type: 'income', date: '2026-12-10T12:00:00.000Z', amount: '0.1',
    item: { id: 3, name: 'Acme', tracksAccount: true }, category: { id: 1, name: 'Abonos' },
    account: { id: 9, name: 'Banco', currency: 'ARS' }, createdBy: { avatar: 'x.png' }, taxes: [], childMovements: [], ...over,
  })

  it('movimientos: recorta filas pero suma todo, por moneda y sin errores de coma flotante', async () => {
    const data = [
      mov(1), mov(2, { amount: '0.2' }),
      mov(3, { amount: '100', account: { id: 8, name: 'Dólares', currency: 'USD' } }),
      mov(4, { type: 'expense', amount: '7', sourceMovementId: 1 }),
      mov(5, { amount: '50', check: { number: '123', status: 'pending', estimatedCollectionDate: '2027-01-05T12:00:00.000Z' } }),
    ]
    const { call } = fakeCall({ '/finanzas/movements': { status: 200, data } })
    const { data: out } = await byName('finanzas_movements_list').run({ limit: 1 }, call)

    expect(out).toMatchObject({ total: 5, returned: 1 })
    expect(out.movements).toEqual([{
      id: 1, type: 'income', date: '2026-12-10', item: { id: 3, name: 'Acme' }, category: 'Abonos', account: 'Banco', amount: '0.1', currency: 'ARS',
    }])
    expect(out.totals).toEqual({ income: { ARS: '50.3', USD: '100' }, expense: { ARS: '7' }, pendingChecks: { ARS: '50' } })
  })

  it('facturas: pendiente neto de cobros y notas; la rechazada no suma y la NC resta', async () => {
    const inv = (id, over) => ({ id, number: `FC ${id}`, kind: 'invoice', concept: 'Abono', issueDate: '2026-12-01T12:00:00.000Z', dueDate: '2026-12-10T12:00:00.000Z', currency: 'ARS', collected: '0', credited: '0', arcaResponseRaw: { grande: true }, ...over })
    const data = [
      inv(1, { amount: '1000', collected: '300', credited: '100', status: 'partial' }),
      inv(2, { amount: '500', collected: '500', status: 'paid' }),
      inv(3, { amount: '999', status: 'rejected', arcaStatus: 'rejected' }),
      inv(4, { amount: '100', kind: 'credit_note', status: 'credit_note' }),
      inv(5, { amount: '20', currency: 'USD', status: 'overdue' }),
    ]
    const { call, calls } = fakeCall({ '/finanzas/invoices': { status: 200, data } })
    const { data: out } = await byName('finanzas_invoices_list').run({ customerId: 3 }, call)

    expect(calls[0].query).toEqual({ itemId: 3 })
    expect(out.totals).toEqual({ invoiced: { ARS: '1400', USD: '20' }, pending: { ARS: '600', USD: '20' } })
    expect(out.invoices[0].pending).toBe('600')
    expect(out.invoices[0]).not.toHaveProperty('arcaResponseRaw')
    // Vencida con un cobro parcial: el status no lo dice, `daysOverdue` sí.
    expect(out.invoices[0]).toMatchObject({ status: 'partial', daysOverdue: 19 })
    expect(out.invoices[1]).not.toHaveProperty('daysOverdue')
  })

  it('ledger: avisa si el cliente no tiene la moneda pedida', async () => {
    const { call } = fakeCall({ '/finanzas/customers/3/ledger': { status: 200, data: { currency: 'ARS', currencies: ['ARS'], openingBalance: '0', rows: [] } } })
    const tool = byName('finanzas_customer_ledger')
    expect((await tool.run({ customerId: 3, currency: 'USD' }, call)).data.warning).toMatch(/USD/)
    expect((await tool.run({ customerId: 3, currency: 'ARS' }, call)).data.warning).toBeUndefined()
  })

  it('cheques: pendientes por default; "all" no filtra', async () => {
    const { call, calls } = fakeCall()
    await byName('finanzas_checks_list').run({}, call)
    await byName('finanzas_checks_list').run({ status: 'all' }, call)
    expect(calls.map(c => c.query.status)).toEqual(['pending', undefined])
  })
})
