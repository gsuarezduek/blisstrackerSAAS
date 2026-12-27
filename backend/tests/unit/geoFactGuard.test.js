/**
 * geoFactGuard: datos duros del negocio que no salen de ninguna fuente se reemplazan por
 * un placeholder después de la IA. Casos de la auditoría GEO #477 del proyecto 2.
 */
const { guardAuditFacts, scrubText, looseNormalize, findFoundingYears } = require('../../src/lib/geoFactGuard')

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

describe('scrubText — antigüedad deducible del año de fundación (#511)', () => {
  const now = new Date().getFullYear()
  const years = [now - 23]
  it('conserva "20+ años" si el sitio dice desde cuándo opera, y no una cifra que no da', () => {
    expect(scrubText('Tiene 20+ años de operación', idx, years).text).toContain('20+ años')
    expect(scrubText('Tiene 23 años', idx, years).text).toContain('23 años')
    expect(scrubText('Tiene más de 40 años', idx, years).text).toBe('Tiene {{CANTIDAD}} años')
    expect(scrubText('Tiene 20+ años', idx).text).toBe('Tiene {{CANTIDAD}} años')
  })
  it('una ventana de tiempo no es un dato del negocio (#512 y #513)', () => {
    for (const t of ['fechas recientes (últimos 1-2 años)', 'en los últimos 2 años', 'últimos 1 a 2 años']) {
      expect(scrubText(t, idx).text).toBe(t)
    }
    expect(scrubText('Tiene 1-2 años', idx).text).toContain('{{CANTIDAD}}')
    expect(scrubText('Sumó 780 clientes en los últimos 2 años', idx).text).toBe('Sumó {{CANTIDAD}} clientes en los últimos 2 años')
  })
  it('lee el año de las fuentes', () => {
    expect(findFoundingYears('Operando desde 2003. Agencia desde agosto de 2009.')).toEqual([2003, 2009])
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

// Auditoría #507: lo que se escapó del primer filtro.
describe('scrubText — formatos que se escapaban', () => {
  it('horarios con a.m./p.m.', () => {
    const { text } = scrubText("Indicá horarios de retiro (ej. '7 a.m. a 10 p.m.').", idx)
    expect(text).not.toMatch(/7 a\.m\.|10 p\.m\./)
    expect(text).toContain('{{HORARIO}}')
    expect(scrubText('Abierto de 9am a 8pm', idx).text).toBe('Abierto de {{HORARIO}}')
  })

  it('no confunde palabras que empiezan con "am"/"pm"', () => {
    const t = 'Se rastrearon 3 ambientes'
    expect(scrubText(t, idx).text).toBe(t)
  })

  it('24x7 y 24/7/365', () => {
    expect(scrubText('Soporte 24x7', idx).text).toBe('Soporte {{HORARIO}}')
    expect(scrubText('Atención 24/7/365', idx).text).toBe('Atención {{HORARIO}}')
  })
})

describe('guardAuditFacts — dropItem', () => {
  it('descarta el hallazgo entero cuando la regla lo dice, y deja constancia', () => {
    const out = guardAuditFacts({
      items: [{ title: 'Article schema y bylines ausentes en home', action: 'Agregá Article' }, { title: 'FAQ', action: 'Sumá FAQ' }],
      negativeSignals: [],
    }, [PAGE], { dropItem: i => (/Article/.test(i.title) ? 'Article en la home' : null) })
    expect(out.items.map(i => i.title)).toEqual(['FAQ'])
    expect(out.dropped).toEqual([{ title: 'Article schema y bylines ausentes en home', reason: 'Article en la home' }])
  })
})

