const { tools } = require('../../src/mcp/toolCatalog')

// `project_meetings_list`: lectura de las Reuniones del proyecto por MCP. El endpoint
// (`GET /projects/:id/meetings`) tiene sus propios tests; acá se prueba el recorte
// que hace la tool para el agente.

const tool = tools.find(t => t.name === 'project_meetings_list')

const payload = {
  total: 7,
  members: [
    { id: 1, name: 'Ana', avatar: 'a.png', role: 'admin', inTeam: true },
    { id: 2, name: 'Beto', avatar: 'b.png', role: 'member', inTeam: false },
  ],
  meetings: [
    {
      id: 10, date: '2026-12-18', title: 'Kickoff', type: 'client',
      notes: '<p>Se acordó X</p>', aiSummary: 'Resumen', aiTranscript: 'bla '.repeat(5000),
      startedAt: '2026-12-18T13:00:00Z', endedAt: '2026-12-18T14:00:00Z', durationMins: 60,
      running: false, started: true, createdAt: '2026-12-18T12:00:00Z',
      participants: [{ id: 1, userId: 1, name: 'Ana', avatar: 'a.png', taskId: 5, taskStatus: 'COMPLETED' }],
      todos: [
        { id: 100, title: 'Mandar propuesta', ownerId: 2, done: false, order: 0, taskId: 50, task: { id: 50, status: 'PENDING', description: 'Mandar propuesta' } },
        { id: 101, title: 'Sin dueño', ownerId: null, done: false, order: 1, taskId: null, task: null },
      ],
    },
    {
      id: 11, date: '2026-12-20', title: null, type: 'internal', notes: null,
      aiSummary: null, aiTranscript: null, startedAt: null, endedAt: null, durationMins: null,
      running: false, started: false, participants: [], todos: [],
    },
  ],
}

function fakeCall(res = { status: 200, data: payload }) {
  const calls = []
  return { calls, call: async (method, path, opts = {}) => { calls.push({ method, path, query: opts.query }); return res } }
}

describe('project_meetings_list', () => {
  it('pide la página al endpoint del proyecto, 10 por default', async () => {
    const { call, calls } = fakeCall()
    await tool.run({ projectId: 3 }, call)
    expect(calls).toEqual([{ method: 'GET', path: '/projects/3/meetings', query: { take: 10, skip: undefined } }])

    const second = fakeCall()
    await tool.run({ projectId: 3, limit: 25, skip: 10 }, second.call)
    expect(second.calls[0].query).toEqual({ take: 25, skip: 10 })
  })

  it('recorta: sin miembros ni avatares, con el nombre del responsable y sin la transcripción', async () => {
    const { call } = fakeCall()
    const { data } = await tool.run({ projectId: 3 }, call)

    expect(data.members).toBeUndefined()
    expect(data.total).toBe(7)
    const [m, empty] = data.meetings
    expect(m).toEqual({
      id: 10, date: '2026-12-18', title: 'Kickoff', type: 'client', status: 'finished', durationMins: 60,
      participants: ['Ana'], notes: '<p>Se acordó X</p>', aiSummary: 'Resumen', hasTranscript: true,
      todos: [
        { id: 100, title: 'Mandar propuesta', done: false, ownerId: 2, owner: 'Beto', taskId: 50, taskStatus: 'PENDING' },
        { id: 101, title: 'Sin dueño', done: false, owner: null },
      ],
    })
    expect(empty).toEqual({
      id: 11, date: '2026-12-20', type: 'internal', status: 'not_started',
      participants: [], notes: null, aiSummary: null, todos: [],
    })
  })

  it('con includeTranscript trae la transcripción', async () => {
    const { call } = fakeCall()
    const { data } = await tool.run({ projectId: 3, includeTranscript: true }, call)
    expect(data.meetings[0].aiTranscript).toBe(payload.meetings[0].aiTranscript)
    expect(data.meetings[0].hasTranscript).toBeUndefined()
  })

  it('una reunión en curso sale como running', async () => {
    const running = { ...payload, meetings: [{ ...payload.meetings[1], startedAt: 'x', running: true, started: true }] }
    const { call } = fakeCall({ status: 200, data: running })
    const { data } = await tool.run({ projectId: 3 }, call)
    expect(data.meetings[0].status).toBe('running')
  })

  it('un error (proyecto privado, inexistente) pasa tal cual', async () => {
    const err = { status: 403, data: { error: 'Proyecto privado' } }
    const { call } = fakeCall(err)
    expect(await tool.run({ projectId: 3 }, call)).toBe(err)
  })
})
