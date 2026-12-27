// El shim de src/tests/happyDomShims.js (cargado en setup.js): sin él, DOMPurify 3.5
// no reconoce ningún elemento en happy-dom y los tests de saneado no prueban nada.
import { describe, test, expect } from 'vitest'
import DOMPurify from 'dompurify'

describe('shim de happy-dom', () => {
  test('el getter de Node.prototype resuelve según el tipo de nodo, como en un navegador', () => {
    const get = (prop, node) => Object.getOwnPropertyDescriptor(Node.prototype, prop).get.call(node)
    const img = document.createElement('img')
    expect(get('nodeName', img)).toBe('IMG')
    expect(get('nodeName', document.createTextNode('x'))).toBe('#text')
    expect(get('nodeType', img)).toBe(1)
    expect(get('ownerDocument', img)).toBe(document)
  })

  test('DOMPurify sanea de verdad en el entorno de tests', () => {
    const out = DOMPurify.sanitize('<b>x</b><img src="x" onerror="alert(1)"><a href="javascript:alert(1)">l</a>')
    expect(out).toContain('<b>x</b>')
    expect(out).toContain('<img src="x">')
    expect(out).not.toMatch(/onerror|javascript:/i)
  })
})
