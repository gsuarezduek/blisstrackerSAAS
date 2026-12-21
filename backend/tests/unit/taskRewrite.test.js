// Coach GTD: validación de lo que devuelve la IA en `tareasVagas` (lib/taskRewrite.js).
// La IA puede devolver cualquier cosa: solo pasan tareas elegibles, a lo sumo 2.
const { pickRewrites, rewriteTag } = require('../../src/lib/taskRewrite')

const eligible = new Map([
  [10, 'Trabajar en la web'],
  [11, 'Demo WhatsApp'],
  [12, 'Cosas de Acme'],
])

describe('pickRewrites', () => {
  it('toma las elegibles con su descripción original', () => {
    expect(pickRewrites([{ id: 10, sugerida: 'Enviar 3 opciones de homepage para aprobación' }], eligible))
      .toEqual([{ taskId: 10, original: 'Trabajar en la web', suggestion: 'Enviar 3 opciones de homepage para aprobación' }])
  })

  it('a lo sumo 2, sin repetir tarea', () => {
    const out = pickRewrites([
      { id: 10, sugerida: 'A' }, { id: 10, sugerida: 'B' }, { id: 11, sugerida: 'C' }, { id: 12, sugerida: 'D' },
    ], eligible)
    expect(out.map(r => r.taskId)).toEqual([10, 11])
  })

  it('descarta ids que no se ofrecieron, ids como texto inválido y sugerencias vacías o larguísimas', () => {
    expect(pickRewrites([
      { id: 99, sugerida: 'Otra tarea' },
      { id: 'abc', sugerida: 'x' },
      { id: 11, sugerida: '   ' },
      { id: 12, sugerida: 'x'.repeat(201) },
    ], eligible)).toEqual([])
  })

  it('acepta el id como string numérico y limpia espacios', () => {
    expect(pickRewrites([{ id: '11', sugerida: '  Grabar   la demo del bot ' }], eligible)[0])
      .toEqual({ taskId: 11, original: 'Demo WhatsApp', suggestion: 'Grabar la demo del bot' })
  })

  it('una "sugerencia" igual a la tarea no es sugerencia', () => {
    expect(pickRewrites([{ id: 10, sugerida: ' trabajar en la WEB ' }], eligible)).toEqual([])
  })

  it('basura o nada elegible → []', () => {
    expect(pickRewrites(null, eligible)).toEqual([])
    expect(pickRewrites('Trabajar en web → Enviar…', eligible)).toEqual([])
    expect(pickRewrites([{ id: 10, sugerida: 'x' }], new Map())).toEqual([])
  })

  it('rewriteTag marca la tarea en el contexto', () => {
    expect(rewriteTag(10)).toBe(' [id:10]')
  })
})
