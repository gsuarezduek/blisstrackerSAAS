/**
 * geoFactGuard: datos duros del negocio que no salen de ninguna fuente se reemplazan por
 * un placeholder después de la IA. Casos de la auditoría GEO #477 del proyecto 2.
 */
const { guardAuditFacts, scrubText, looseNormalize } = require('../../src/lib/geoFactGuard')

const PAGE = 'Alquiler de autos en Mendoza. Atención de 9 a 20 hs. Entrega en el aeropuerto. Más de 500 clientes. Tarifas desde US$ 35 por día.'
const idx = looseNormalize(PAGE)

describe('scrubText — lo inventado se reemplaza', () => {
  it('el horario y el tiempo de entrega que no existen en el sitio', () => {
    const { text, replaced } = scrubText('Publicá los horarios (7-22 h, 365 días) y el tiempo de entrega (10-15 min).', idx)
    expect(text).not.toMatch(/7-22/)
    expect(text).not.toMatch(/10-15 min/)
    expect(text).not.toMatch(/365 días/)
    expect(text).toContain('{{HORARIO}}')
    expect(text).toContain('{{TIEMPO}}')
    expect(replaced.map(r => r.original)).toEqual(expect.arrayContaining(['7-22 h', '10-15 min']))
  })

  it('la cantidad de reseñas y el promedio de estrellas', () => {
    const { text } = scrubText('Mostrá las 780 reseñas con promedio 4.8 estrellas.', idx)
    expect(text).not.toMatch(/780/)
    expect(text).not.toMatch(/4\.8/)
    expect(text).toContain('{{CANTIDAD}}')
    expect(text).toContain('{{PROMEDIO_DE_RESEÑAS}}')
  })

  it('un precio inventado', () => {
    expect(scrubText('Indicá que el alquiler arranca en $25.000 por día.', idx).text).toContain('{{PRECIO}}')
  })
})

describe('scrubText — lo que está en las fuentes se conserva', () => {
  it('el horario real, aunque esté escrito distinto', () => {
    expect(scrubText('Destacá el horario 9-20 h en el hero.', idx).text).toContain('9-20 h')
    expect(scrubText('Atención de 9 a 20 horas', idx).text).toContain('9 a 20 horas')
  })

  it('cantidades y precios que publica el sitio', () => {
    expect(scrubText('Ya tienen más de 500 clientes', idx).text).toContain('más de 500 clientes')
    expect(scrubText('Tarifas desde US$ 35', idx).text).toContain('US$ 35')
  })

  it('no toca números que no son datos del negocio', () => {
    const t = 'El componente schema quedó en 45/100; se rastrearon 4 páginas y la fecha tiene más de 12-18 meses. El 60% del contenido es genérico.'
    expect(scrubText(t, idx).text).toBe(t)
  })

  it('no toca un placeholder que ya puso la IA', () => {
    const t = 'Agregá {{CANTIDAD_DE_RESEÑAS}} reseñas verificadas.'
    expect(scrubText(t, idx).text).toBe(t)
  })
})

describe('guardAuditFacts', () => {
  it('limpia títulos, descripciones, acciones e impacto, y señales negativas, sin mutar', () => {
    const result = {
      score: 61,
      items: [{ title: 'Horarios', description: 'x', action: 'Escribí 7-22 h', impact: 'medio' }],
      negativeSignals: [{ title: 'y', description: 'Dice 10-15 min sin fuente' }],
    }
    const out = guardAuditFacts(result, [PAGE])
    expect(out.items[0].action).toBe('Escribí {{HORARIO}}')
    expect(out.negativeSignals[0].description).toContain('{{TIEMPO}}')
    expect(out.replaced).toHaveLength(2)
    expect(result.items[0].action).toBe('Escribí 7-22 h') // no muta
    expect(out.score).toBe(61)
  })

  it('el bloque de datos del negocio también es fuente', () => {
    const facts = 'Horarios de atención (Google Mi Negocio): 7 a 22 h'
    const out = guardAuditFacts({ items: [{ action: 'Publicá 7-22 h' }] }, [PAGE, facts])
    expect(out.items[0].action).toBe('Publicá 7-22 h')
  })
})
