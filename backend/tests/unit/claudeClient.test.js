// El SDK de Anthropic 1.x manda la versión de API `2026-10-21` (antes `2023-06-01`).
// En esa versión `temperature`, `top_p` y `top_k` dan 400 en todos los modelos, aun
// con su valor por defecto, así que una llamada que los agregue rompe en producción
// mientras los tests (que mockean a Claude) siguen verdes. Este archivo cuida las dos
// cosas: que el cliente compartido hable la versión nueva y que nadie los vuelva a
// mandar. Guía: https://platform.claude.com/docs/en/api/migration-2026-10-21
const fs = require('fs')
const path = require('path')

jest.mock('../../src/lib/prisma', () => ({}))
jest.mock('../../src/lib/tokenBudget', () => ({ assertTokenBudget: jest.fn(), hasTokenBudget: jest.fn() }))
jest.mock('../../src/lib/logTokens', () => ({ logTokens: jest.fn(() => Promise.resolve()) }))

const { anthropic } = require('../../src/lib/claude')

const SRC = path.join(__dirname, '..', '..', 'src')

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(p, out)
    else if (/\.c?js$/.test(ent.name)) out.push(p)
  }
  return out
}

describe('cliente compartido de Claude', () => {
  it('manda la versión de API 2026-10-21 y la key como Bearer, sin tocar los parámetros', async () => {
    let sent
    const client = anthropic.withOptions({
      maxRetries: 0,
      apiKey: 'sk-test',
      fetch: async (url, init) => {
        sent = { url: String(url), headers: Object.fromEntries(new Headers(init.headers)), body: JSON.parse(init.body) }
        return new Response(JSON.stringify({
          id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5',
          content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn',
          usage: { input_tokens: 1, output_tokens: 1 },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      },
    })

    const params = { model: 'claude-haiku-5-5', max_tokens: 10, fallbacks: 'default', messages: [{ role: 'user', content: 'hola' }] }
    const msg = await client.messages.create(params, { headers: { 'anthropic-beta': 'server-side-fallback-2026-07-01' } })

    expect(msg.content[0].text).toBe('ok')
    expect(sent.headers['anthropic-version']).toBe('2026-10-21')
    expect(sent.headers.authorization).toBe('Bearer sk-test')
    expect(sent.headers['anthropic-beta']).toBe('server-side-fallback-2026-07-01')
    expect(sent.body).toEqual(params)
  })

  it('ningún archivo de src/ manda temperature, top_p ni top_k (dan 400 en 2026-10-21)', () => {
    const offenders = []
    for (const file of walk(SRC)) {
      const text = fs.readFileSync(file, 'utf8')
      if (/\b(temperature|top_p|top_k)\s*:/.test(text)) offenders.push(path.relative(SRC, file))
    }
    expect(offenders).toEqual([])
  })
})
