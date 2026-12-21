// Volver adonde estaba después del login (auditoría 6.4): solo rutas internas.
import { describe, it, expect, beforeEach } from 'vitest'
import { safeNextPath, loginPathFor, rememberNextPath, takeNextPath } from '../../utils/postLoginPath'

describe('safeNextPath', () => {
  it('acepta rutas internas con query y hash', () => {
    expect(safeNextPath('/proyectos/7?tab=nube#x')).toBe('/proyectos/7?tab=nube#x')
  })
  it('rechaza lo que podría salir del sitio', () => {
    for (const p of ['https://evil.com', '//evil.com', '/\\evil.com', 'javascript:alert(1)', '/javascript:alert(1)', 'proyectos', '', null, '/x\n']) {
      expect(safeNextPath(p)).toBeNull()
    }
  })
  it('rechaza el propio login (bucles) y el inicio (no hace falta)', () => {
    for (const p of ['/login', '/login?next=/x', '/auth?code=1', '/oauth-result', '/']) {
      expect(safeNextPath(p)).toBeNull()
    }
  })
})

describe('loginPathFor', () => {
  it('lleva la ruta en ?next=', () => {
    expect(loginPathFor({ pathname: '/ventas', search: '?lead=4', hash: '' })).toBe(`/login?next=${encodeURIComponent('/ventas?lead=4')}`)
  })
  it('sin ruta útil, el login pelado', () => {
    expect(loginPathFor({ pathname: '/' })).toBe('/login')
  })
})

describe('rememberNextPath / takeNextPath', () => {
  beforeEach(() => sessionStorage.clear())
  it('guarda, devuelve una vez y borra', () => {
    rememberNextPath('/finanzas?tab=cheques')
    expect(takeNextPath()).toBe('/finanzas?tab=cheques')
    expect(takeNextPath()).toBeNull()
  })
  it('una ruta inválida borra la que hubiera', () => {
    rememberNextPath('/finanzas')
    rememberNextPath('https://evil.com')
    expect(takeNextPath()).toBeNull()
  })
  it('revalida al leer (alguien escribió el storage a mano)', () => {
    sessionStorage.setItem('postLoginPath', '//evil.com')
    expect(takeNextPath()).toBeNull()
  })
})
