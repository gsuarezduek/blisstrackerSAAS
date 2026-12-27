jest.mock('../../src/lib/claude', () => ({ anthropic: { messages: { create: jest.fn() } } }))
jest.mock('../../src/lib/logTokens', () => ({ logTokens: jest.fn() }))
const { anthropic } = require('../../src/lib/claude')
const { COMPONENT_WEIGHTS, computeGeoScore, normalizeComponents } = require('../../src/lib/geoScore')
const { analyzeWithAi } = require('../../src/services/geoAudit.service')

const A507 = { citability: 52, brandAuthority: 38, eeat: 48, technical: 72, schema: 75, platforms: 65 }
const A508 = { citability: 48, brandAuthority: 32, eeat: 42, technical: 72, schema: 75, platforms: 68 }
const reply = obj => ({ content: [{ text: JSON.stringify(obj) }], usage: { input_tokens: 1, output_tokens: 1 }, stop_reason: 'end_turn' })
const OPTS = { workspaceId: 1, userId: 1, logTag: 'test' }

describe('computeGeoScore', () => {
  test('los pesos suman 1 y da la suma ponderada real de #507 y #508', () => {
    expect(Object.values(COMPONENT_WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1)
    expect(computeGeoScore(A507)).toBe(55)
    expect(computeGeoScore(A508)).toBe(52)
  })

  test('acota a 0-100, redondea y falla si falta un componente', () => {
    expect(normalizeComponents({ ...A507, schema: 140, eeat: '47.6' })).toMatchObject({ schema: 100, eeat: 48 })
    expect(() => computeGeoScore({ ...A507, eeat: null })).toThrow(/eeat/)
    expect(() => computeGeoScore(undefined)).toThrow()
  })
})

describe('analyzeWithAi', () => {
  beforeEach(() => { anthropic.messages.create.mockReset(); jest.spyOn(console, 'error').mockImplementation(() => {}) })
  afterEach(() => console.error.mockRestore())

  test('ignora el score de la IA y no manda parámetros de muestreo (400 en la API 2026-10-21)', async () => {
    anthropic.messages.create.mockResolvedValue(reply({ score: 99, components: A508, items: [] }))
    const { result } = await analyzeWithAi('x', OPTS)
    expect(result.score).toBe(52)
    const params = anthropic.messages.create.mock.calls[0][0]
    expect(params).not.toHaveProperty('temperature')
    expect(params).toMatchObject({ model: expect.stringMatching(/^claude-/), max_tokens: 8192 })
  })

  test('si falta un componente reintenta una vez; si sigue faltando, falla', async () => {
    const { eeat, ...incomplete } = A507
    anthropic.messages.create.mockResolvedValueOnce(reply({ components: incomplete })).mockResolvedValueOnce(reply({ components: A507 }))
    expect((await analyzeWithAi('x', OPTS)).result.score).toBe(55)
    anthropic.messages.create.mockResolvedValue(reply({ components: incomplete }))
    await expect(analyzeWithAi('x', OPTS)).rejects.toThrow(/eeat/)
  })
})
