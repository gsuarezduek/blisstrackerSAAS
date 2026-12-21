// Reingreso sin salir de la pantalla (auditoría 6.2): el modal aparece con la
// sesión vencida, pide contraseña (y el código del 2FA si hace falta) y destraba
// los pedidos en espera. Ver components/SessionExpiredModal.jsx.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'

const post = vi.fn()
vi.mock('../../api/client', () => ({ default: { post: (...a) => post(...a) } }))
const resumeSession = vi.fn()
const abandonSession = vi.fn()
vi.mock('../../lib/sessionExpiry', () => ({ resumeSession: (...a) => resumeSession(...a), abandonSession: (...a) => abandonSession(...a) }))

import SessionExpiredModal from '../../components/SessionExpiredModal'

function memoryStorage() {
  const map = new Map()
  return { getItem: k => (map.has(k) ? map.get(k) : null), setItem: (k, v) => { map.set(k, String(v)) }, removeItem: k => { map.delete(k) } }
}
const b64 = o => btoa(JSON.stringify(o)).replace(/=+$/, '')
const jwtFor = claims => `${b64({ alg: 'HS256' })}.${b64(claims)}.x`

function expire() {
  act(() => { window.dispatchEvent(new CustomEvent('bliss:session-expired')) })
}

beforeEach(() => {
  post.mockReset(); resumeSession.mockReset(); abandonSession.mockReset()
  vi.stubGlobal('localStorage', memoryStorage())
  localStorage.setItem('token', jwtFor({ userId: 7, email: 'ana@bliss.com' }))
})
afterEach(() => vi.unstubAllGlobals())

describe('SessionExpiredModal', () => {
  it('no se ve hasta que vence la sesión; aparece con el email de la sesión', () => {
    render(<SessionExpiredModal />)
    expect(screen.queryByText('Tu sesión venció')).toBeNull()
    expire()
    expect(screen.getByText('Tu sesión venció')).toBeInTheDocument()
    expect(screen.getByLabelText('Email')).toHaveValue('ana@bliss.com')
  })

  it('con la contraseña reingresa y destraba los pedidos con el token nuevo', async () => {
    const nuevo = jwtFor({ userId: 7 })
    post.mockImplementation(url => Promise.resolve({ data: url === '/auth/login' ? { token: nuevo } : {} }))
    render(<SessionExpiredModal />)
    expire()
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'secreta' } })
    fireEvent.click(screen.getByText('Ingresar'))
    await waitFor(() => expect(resumeSession).toHaveBeenCalledWith(nuevo))
    expect(post).toHaveBeenCalledWith('/auth/login', { email: 'ana@bliss.com', password: 'secreta' }, { skipAuthRedirect: true })
  })

  it('con 2FA pide el código y después reingresa', async () => {
    const nuevo = jwtFor({ userId: 7 })
    post.mockImplementation(url => Promise.resolve({ data:
      url === '/auth/login' ? { mfaRequired: true, mfaToken: 'reto' } : url === '/auth/mfa/verify' ? { token: nuevo } : {} }))
    render(<SessionExpiredModal />)
    expire()
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'secreta' } })
    fireEvent.click(screen.getByText('Ingresar'))
    expect(await screen.findByText('Verificar')).toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText('123456'), { target: { value: '123456' } })
    fireEvent.click(screen.getByText('Verificar'))
    await waitFor(() => expect(resumeSession).toHaveBeenCalledWith(nuevo))
    expect(post).toHaveBeenCalledWith('/auth/mfa/verify', { mfaToken: 'reto', code: '123456' }, { skipAuthRedirect: true })
  })

  it('contraseña incorrecta: muestra el error y sigue abierto', async () => {
    post.mockRejectedValue({ response: { status: 401, data: { error: 'Credenciales inválidas' } } })
    render(<SessionExpiredModal />)
    expire()
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'mal' } })
    fireEvent.click(screen.getByText('Ingresar'))
    expect(await screen.findByText('Credenciales inválidas')).toBeInTheDocument()
    expect(resumeSession).not.toHaveBeenCalled()
  })

  it('si entra otra persona no reusa la pantalla: recarga al inicio', async () => {
    const original = window.location
    const go = vi.fn()
    Object.defineProperty(window, 'location', { configurable: true, value: { set href(v) { go(v) } } })
    post.mockResolvedValue({ data: { token: jwtFor({ userId: 99 }) } })
    render(<SessionExpiredModal />)
    expire()
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'x' } })
    fireEvent.click(screen.getByText('Ingresar'))
    await waitFor(() => expect(go).toHaveBeenCalledWith('/'))
    expect(resumeSession).not.toHaveBeenCalled()
    Object.defineProperty(window, 'location', { configurable: true, value: original })
  })

  it('"ir al login" abandona la sesión (para quien entra con Google)', () => {
    render(<SessionExpiredModal />)
    expire()
    fireEvent.click(screen.getByText(/ir al login/))
    expect(abandonSession).toHaveBeenCalled()
  })
})
