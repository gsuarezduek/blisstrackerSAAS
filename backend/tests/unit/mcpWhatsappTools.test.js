// Tools de WhatsApp del MCP (Fase 5 de "WhatsApp por proyecto"):
//  - `projectId` elige el ámbito: sin él, Ventas (/whatsapp); con él, el
//    proyecto (/whatsapp-proyectos/projects/:id). Un solo prefijo de tools.
//  - PUT /bot reemplaza la config, así que las tools que cambian una parte leen,
//    combinan y guardan todo (si no, editar el prompt apagaba el bot).
const { tools, waPath, botConfigBody } = require('../../src/mcp/toolCatalog')

const tool = name => tools.find(t => t.name === name)

const SAVED = {
  id: 3, workspaceId: 1, projectId: 10, createdAt: '2026-12-01',
  enabled: true, onlyNewConversations: false, agentWaitMins: 5, prompt: 'Sos la panadería', blockedWords: ['política'],
  escalationWords: ['reclamo'], examples: [{ question: '¿Horario?', answer: '9 a 18' }], handoffMessage: 'Te paso con alguien',
  model: 'haiku-5-5', scheduleMode: 'hours', schedule: [{ day: 1, from: '09:00', to: '18:00' }], outOfHoursMessage: null,
  stopOnHumanReply: true, monthlyCostCapUsd: '15',
}

function fakeCall(responses = {}) {
  const calls = []
  const fn = async (method, path, opts = {}) => {
    calls.push({ method, path, ...opts })
    return responses[`${method} ${path}`] || { status: 200, data: method === 'GET' ? SAVED : { ...opts.body } }
  }
  fn.calls = calls
  return fn
}

describe('ámbito', () => {
  it('waPath: Ventas sin projectId, el proyecto con él', () => {
    expect(waPath(undefined, '/bot')).toBe('/whatsapp/bot')
    expect(waPath(10, '/bot')).toBe('/whatsapp-proyectos/projects/10/bot')
  })

  it('todas las tools de WhatsApp aceptan projectId', () => {
    const wa = tools.filter(t => t.name.startsWith('whatsapp_'))
    expect(wa.length).toBeGreaterThanOrEqual(17)
    for (const t of wa) expect(t.inputSchema.projectId).toBeDefined()
  })

  it('las 7 de siempre siguen apuntando a Ventas sin projectId', () => {
    expect(tool('whatsapp_conversations_list').request({}).path).toBe('/whatsapp/conversations')
    expect(tool('whatsapp_message_send').request({ conversationId: 4, text: 'hola' })).toEqual({
      method: 'POST', path: '/whatsapp/conversations/4/messages', body: { content: 'hola' },
    })
  })

  it('con projectId, al proyecto', () => {
    expect(tool('whatsapp_message_send').request({ projectId: 10, conversationId: 4, text: 'hola' }).path)
      .toBe('/whatsapp-proyectos/projects/10/conversations/4/messages')
  })

  it('allProjects lista la bandeja de todos los proyectos', () => {
    expect(tool('whatsapp_conversations_list').request({ allProjects: true }).path).toBe('/whatsapp-proyectos/conversations')
    // Con un proyecto, manda el proyecto.
    expect(tool('whatsapp_conversations_list').request({ allProjects: true, projectId: 10 }).path)
      .toBe('/whatsapp-proyectos/projects/10/conversations')
  })

  it('return_to_bot manda la nota y replyNow', () => {
    expect(tool('whatsapp_conversation_return_to_bot').request({ projectId: 10, conversationId: 4, note: 'ya cotizado', replyNow: true }).body)
      .toEqual({ botEnabled: true, botNote: 'ya cotizado', replyNow: true })
  })
})

describe('config del bot: leer, combinar, guardar', () => {
  it('botConfigBody deja solo lo que acepta PUT /bot', () => {
    const body = botConfigBody(SAVED)
    expect(body).not.toHaveProperty('id')
    expect(body).not.toHaveProperty('createdAt')
    expect(body.prompt).toBe('Sos la panadería')
    expect(body.monthlyCostCapUsd).toBe('15')
  })

  it('config_update cambia solo lo pedido y conserva el resto (incluido enabled)', async () => {
    const call = fakeCall()
    const res = await tool('whatsapp_bot_config_update').run({ projectId: 10, prompt: 'Nuevo' }, call)
    expect(res.status).toBe(200)
    const put = call.calls.find(c => c.method === 'PUT')
    expect(put.path).toBe('/whatsapp-proyectos/projects/10/bot')
    expect(put.body).toEqual({ ...botConfigBody(SAVED), prompt: 'Nuevo' })
  })

  it('config_update devuelve el error de la lectura sin guardar', async () => {
    const call = fakeCall({ 'GET /whatsapp/bot': { status: 403, data: { error: 'sin acceso' } } })
    const res = await tool('whatsapp_bot_config_update').run({ prompt: 'x' }, call)
    expect(res.status).toBe(403)
    expect(call.calls.some(c => c.method === 'PUT')).toBe(false)
  })

  it('set_status cambia solo enabled', async () => {
    const call = fakeCall()
    const res = await tool('whatsapp_bot_set_status').run({ projectId: 10, enabled: false }, call)
    expect(res.data).toEqual({ enabled: false })
    expect(call.calls.find(c => c.method === 'PUT').body).toEqual({ ...botConfigBody(SAVED), enabled: false })
  })

  it('bot_test prueba la config guardada con los cambios encima', async () => {
    const call = fakeCall()
    const messages = [{ role: 'cliente', text: '¿Abren el domingo?' }]
    await tool('whatsapp_bot_test').run({ projectId: 10, messages, config: { prompt: 'Probando' } }, call)
    const post = call.calls.find(c => c.method === 'POST')
    expect(post.path).toBe('/whatsapp-proyectos/projects/10/bot/test')
    expect(post.body.messages).toEqual(messages)
    expect(post.body.config).toEqual({
      prompt: 'Probando', examples: SAVED.examples, blockedWords: SAVED.blockedWords,
      escalationWords: SAVED.escalationWords, handoffMessage: SAVED.handoffMessage, model: 'haiku-5-5',
    })
  })

  it('documents_upload va por la ruta en JSON', () => {
    expect(tool('whatsapp_bot_documents_upload').request({ projectId: 10, name: 'a.txt', content: 'x' })).toEqual({
      method: 'POST', path: '/whatsapp-proyectos/projects/10/bot/documents/direct', body: { name: 'a.txt', content: 'x' },
    })
  })
})
