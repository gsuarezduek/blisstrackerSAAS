/**
 * Keywords cerca del top 3 en el plan de acción (lib/keywordPushAdvice.js): solo se emite
 * un ítem cuando hay algo concreto que cambiar en una URL concreta. Caso reportado: siete
 * ítems "Empujar '<kw>' a top 3 — Mejorá el contenido y los enlaces internos de la página
 * que rankea" en el proyecto 2, "mdz rent a car" incluida.
 */
const { keywordPushItem, expectedCtr } = require('../../src/lib/keywordPushAdvice')

const SITE = 'https://mdzrentacar.com'
const kw = over => ({
  query: 'alquiler de autos mendoza', position: 6.2, impressions: 900, clicks: 9, ctr: 0.01,
  topPage: `${SITE}/alquiler-autos-mendoza/`, pageCount: 1, ...over,
})

describe('keywordPushItem', () => {
  it('CTR muy por debajo del habitual: acción concreta sobre la URL que rankea', () => {
    const it = keywordPushItem(kw())
    expect(it.title).toBe('Reescribir title y meta description de /alquiler-autos-mendoza/ para "alquiler de autos mendoza"')
    expect(it.detail).toMatch(/CTR 1,0%/)
    expect(it.detail).toMatch(/lo habitual ronda 5,0%/)
    expect(it.priority).toBe('high')
  })

  it('el título no lleva números: es la identidad para "Ignorar"', () => {
    const a = keywordPushItem(kw({ position: 6.2 }))
    const b = keywordPushItem(kw({ position: 7.4, clicks: 3, ctr: 0.003 }))
    expect(a.title).toBe(b.title)
    expect(a.title).not.toMatch(/\d/)
  })

  it('CTR normal para la posición: no hay acción concreta, no es tarea', () => {
    expect(keywordPushItem(kw({ ctr: 0.045, clicks: 40 }))).toBeNull()
  })

  it('nunca es genérico: no queda rastro del texto viejo', () => {
    const it = keywordPushItem(kw())
    expect(`${it.title} ${it.detail}`).not.toMatch(/Empujar|Mejorá el contenido y los enlaces internos/)
  })

  it('excluye búsquedas de marca, aunque el término esté escrito distinto', () => {
    expect(keywordPushItem(kw({ query: 'mdz rent a car' }), { brandTerms: ['mdzrentacar'] })).toBeNull()
  })

  it('excluye las que tienen canibalización abierta (eso ya es su propio ítem)', () => {
    const cannibalQueries = new Set(['alquiler de autos mendoza'])
    expect(keywordPushItem(kw(), { cannibalQueries })).toBeNull()
  })

  it('con pocas impresiones el CTR es ruido: no se opina', () => {
    expect(keywordPushItem(kw({ impressions: 60, clicks: 0, ctr: 0 }))).toBeNull()
  })

  it('sin la URL todavía sincronizada, lo dice en vez de inventarla', () => {
    const it = keywordPushItem(kw({ topPage: null }))
    expect(it.title).toMatch(/de la página que rankea/)
    expect(it.detail).toMatch(/próxima actualización semanal/)
  })

  it('si Search Console mostró varias URLs, manda a revisar canibalización', () => {
    expect(keywordPushItem(kw({ pageCount: 3 })).detail).toMatch(/3 URLs del sitio/)
  })

  it('segunda página: prioridad media, con la referencia de esa zona', () => {
    const it = keywordPushItem(kw({ position: 14, clicks: 0, ctr: 0 }))
    expect(it.priority).toBe('medium')
    expect(expectedCtr(14)).toBe(0.01)
  })
})
