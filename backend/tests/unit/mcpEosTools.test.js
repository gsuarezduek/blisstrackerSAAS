const { tools } = require('../../src/mcp/toolCatalog')

// Tools de EOS por MCP. Lo que tiene lógica propia en el catálogo: los defaults de
// período (semana ISO / trimestre de hoy), el armado del Scorecard (valores del año
// pedido, manuales y automáticos en un solo lugar) y el filtro de Asuntos. Los
// endpoints tienen sus propios tests.

const byName = name => tools.find(t => t.name === name)

function fakeCall(script = {}) {
  const calls = []
  const call = async (method, path, opts = {}) => {
    calls.push({ method, path, query: opts.query, body: opts.body })
    return script[`${method} ${path}`] ?? { status: 200, data: {} }
  }
  return { call, calls }
}

describe('defaults de período', () => {
  beforeAll(() => { jest.useFakeTimers({ now: Date.parse('2026-12-01T15:00:00Z') }) })
  afterAll(() => { jest.useRealTimers() })

  it('semana ISO y trimestre de hoy cuando no se pasan', () => {
    expect(byName('eos_week_get').request({}).query).toEqual({ week: '2026-W49' })
    expect(byName('eos_rocks_list').request({}).query).toEqual({ quarter: '2026-Q4' })
    expect(byName('eos_todo_create').request({ title: 'x' }).body).toEqual({ title: 'x', week: '2026-W49' })
    expect(byName('eos_rock_create').request({ title: 'x' }).body).toEqual({ title: 'x', quarter: '2026-Q4' })
    expect(byName('eos_meeting_notes_append').request({ content: 'acta' })).toEqual({
      method: 'POST', path: '/eos/traction/meetings/2026-W49/notes', body: { content: 'acta' },
    })
  })

  it('la semana ISO 1 puede caer en el año anterior', () => {
    jest.setSystemTime(Date.parse('2027-01-01T15:00:00Z')) // viernes → semana 53 de 2026
    expect(byName('eos_week_get').request({}).query).toEqual({ week: '2026-W53' })
    jest.setSystemTime(Date.parse('2026-12-01T15:00:00Z'))
  })

  it('un período explícito gana', () => {
    expect(byName('eos_week_get').request({ week: '2026-W10' }).query).toEqual({ week: '2026-W10' })
  })
})

describe('eos_scorecard_get', () => {
  const tool = byName('eos_scorecard_get')
  const BASE = {
    members: [{ id: 1, name: 'Ana', avatar: 'a.png', role: 'admin' }],
    metrics: [
      { id: 10, name: 'Leads', frequency: 'weekly', autoKey: null },
      { id: 11, name: 'Tardanzas', frequency: 'weekly', autoKey: 'tardanzas' },
    ],
    entriesMap: { 10: { '2025-W50': 3, '2026-W01': 5, '2026-W02': 7 } },
    autoCatalog: [{ key: 'tardanzas' }],
  }

  it('junta los valores manuales y automáticos del año pedido', async () => {
    const { call, calls } = fakeCall({
      'GET /eos/scorecard': { status: 200, data: BASE },
      'GET /eos/scorecard/auto': { status: 200, data: { year: 2026, data: { tardanzas: { '2026-W01': { value: 2, top3: [] } } } } },
    })
    const res = await tool.run({ year: 2026 }, call)

    expect(calls[1].query).toEqual({ year: 2026 })
    expect(res.data.year).toBe(2026)
    expect(res.data.members).toEqual([{ id: 1, name: 'Ana', role: 'admin' }])
    expect(res.data.metrics[0].values).toEqual({ '2026-W01': 5, '2026-W02': 7 })
    expect(res.data.metrics[1].values).toEqual({ '2026-W01': { value: 2, top3: [] } })
    expect(res.data.warning).toBeUndefined()
  })

  it('si fallan las automáticas, devuelve las manuales con un aviso', async () => {
    const { call } = fakeCall({
      'GET /eos/scorecard': { status: 200, data: BASE },
      'GET /eos/scorecard/auto': { status: 500, data: { error: 'boom' } },
    })
    const res = await tool.run({ year: 2026 }, call)
    expect(res.status).toBe(200)
    expect(res.data.metrics[0].values).toEqual({ '2026-W01': 5, '2026-W02': 7 })
    expect(res.data.metrics[1].values).toEqual({})
    expect(res.data.warning).toMatch(/automáticas/)
  })

  it('un 403 (no es admin / módulo apagado) pasa tal cual', async () => {
    const { call, calls } = fakeCall({ 'GET /eos/scorecard': { status: 403, data: { error: 'Solo admins' } } })
    const res = await tool.run({}, call)
    expect(res.status).toBe(403)
    expect(calls).toHaveLength(1)
  })
})

describe('eos_issues_list', () => {
  const tool = byName('eos_issues_list')
  const DATA = {
    members: [{ id: 1, name: 'Ana', avatar: 'a.png', role: 'admin' }],
    issues: [
      { id: 1, status: 'open', type: 'weekly' },
      { id: 2, status: 'solved', type: 'weekly' },
      { id: 3, status: 'open', type: 'quarterly' },
    ],
  }
  const call = async () => ({ status: 200, data: DATA })

  it('por default solo los abiertos', async () => {
    const res = await tool.run({}, call)
    expect(res.data.issues.map(i => i.id)).toEqual([1, 3])
    expect(res.data.members).toEqual([{ id: 1, name: 'Ana' }])
  })

  it('filtra por estado y tipo', async () => {
    expect((await tool.run({ status: 'all', type: 'weekly' }, call)).data.issues.map(i => i.id)).toEqual([1, 2])
    expect((await tool.run({ status: 'solved' }, call)).data.issues.map(i => i.id)).toEqual([2])
  })
})

describe('escrituras', () => {
  it('eos_scorecard_entry_set manda null para borrar', () => {
    expect(byName('eos_scorecard_entry_set').request({ metricId: 10, period: '2026-W49', value: null })).toEqual({
      method: 'PUT', path: '/eos/scorecard/10/entries/2026-W49', body: { value: null },
    })
  })

  it('eos_issue_update saca el id del body', () => {
    expect(byName('eos_issue_update').request({ issueId: 4, status: 'solved', notes: 'Se decidió X' })).toEqual({
      method: 'PATCH', path: '/eos/issues/4', body: { status: 'solved', notes: 'Se decidió X' },
    })
  })

  // Visión, Personas y Evaluación son de solo lectura por MCP a propósito.
  it('no hay tools que escriban Visión, Personas ni Evaluación', () => {
    const writes = tools.filter(t => t.name.startsWith('eos_'))
      .map(t => t.request ? t.request({ week: '2026-W49', quarter: '2026-Q4', period: '2026-11', metricId: 1, issueId: 1, rockId: 1, todoId: 1, processId: 1, stepId: 1 }) : { method: 'GET' })
      .filter(r => r.method !== 'GET')
      .map(r => r.path)
    expect(writes.some(p => /^\/eos\/?$/.test(p) || /personas|people-analyzer|strikes|accountability|assessment/.test(p))).toBe(false)
  })
})
