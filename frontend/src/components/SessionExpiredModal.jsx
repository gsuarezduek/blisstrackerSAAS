import { useEffect, useState } from 'react'
import { LockKeyhole } from 'lucide-react'
import api from '../api/client'
import { resumeSession, abandonSession } from '../lib/sessionExpiry'
import { decodeToken } from '../lib/sessionRefresh'
import PasswordInput from './PasswordInput'
import MfaCodeInput from './MfaCodeInput'
import { Icon } from './ui/Icon'

/**
 * Reingreso sin salir de la pantalla (auditoría 6.2). Aparece cuando un pedido
 * vuelve con la sesión vencida (lib/sessionExpiry.js): la pantalla de atrás
 * queda como estaba —con lo que se estaba escribiendo— y, al reingresar, los
 * pedidos que quedaron en espera se reintentan. Contraseña y, si la cuenta lo
 * tiene, el código del 2FA. Quien entra con Google va al login de siempre
 * ("Ir al login"): Google no acepta este dominio como origen del botón.
 * Montado una sola vez en App.jsx.
 */
export default function SessionExpiredModal() {
  const [open, setOpen] = useState(false)
  const [email, setEmail] = useState('')
  const [userId, setUserId] = useState(null)
  const [password, setPassword] = useState('')
  const [challenge, setChallenge] = useState(null) // { mfaToken } si la cuenta tiene 2FA
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    function onExpired() {
      const claims = decodeToken(localStorage.getItem('token') || '')
      setEmail(claims?.email || '')
      setUserId(claims?.userId ?? null)
      setPassword(''); setCode(''); setChallenge(null); setError('')
      setOpen(true)
    }
    function onResumed() { setOpen(false) }
    window.addEventListener('bliss:session-expired', onExpired)
    window.addEventListener('bliss:session-resumed', onResumed)
    return () => {
      window.removeEventListener('bliss:session-expired', onExpired)
      window.removeEventListener('bliss:session-resumed', onResumed)
    }
  }, [])

  if (!open) return null

  function finish(token) {
    const claims = decodeToken(token)
    // Entró otra persona: lo que estaba en pantalla era de la anterior. Se recarga.
    if (userId != null && claims?.userId !== userId) {
      localStorage.setItem('token', token)
      window.location.href = '/'
      return
    }
    resumeSession(token)
    api.post('/auth/record-login').catch(() => {})
  }

  async function submitPassword(e) {
    e.preventDefault()
    setError(''); setLoading(true)
    try {
      const { data } = await api.post('/auth/login', { email, password }, { skipAuthRedirect: true })
      if (data.mfaRequired) { setChallenge({ mfaToken: data.mfaToken }); return }
      finish(data.token)
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo ingresar. Revisá la conexión e intentá de nuevo.')
    } finally { setLoading(false) }
  }

  async function submitCode(e) {
    e.preventDefault()
    setError(''); setLoading(true)
    try {
      const { data } = await api.post('/auth/mfa/verify', { mfaToken: challenge.mfaToken, code }, { skipAuthRedirect: true })
      finish(data.token)
    } catch (err) {
      const res = err.response?.data
      if (res?.code === 'MFA_TOO_MANY_ATTEMPTS' || res?.code?.startsWith('MFA_CHALLENGE')) {
        setChallenge(null); setPassword('')
      }
      setError(res?.error || 'No se pudo verificar el código.')
      setCode('')
    } finally { setLoading(false) }
  }

  const input = 'w-full rounded-xl border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-3 py-2.5 text-sm text-gray-900 dark:text-white'

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-sm px-4" data-modal-backdrop>
      <form onSubmit={challenge ? submitCode : submitPassword} role="dialog" aria-labelledby="session-expired-title"
        className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl max-w-sm w-full p-6 space-y-4">
        <div className="text-center">
          <div className="mb-3"><Icon as={LockKeyhole} size={32} className="inline-block text-primary-500" /></div>
          <h2 id="session-expired-title" className="text-lg font-bold text-gray-900 dark:text-white">Tu sesión venció</h2>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
            {challenge
              ? 'Ingresá el código de tu app de autenticación (o un código de recuperación).'
              : 'Volvé a ingresar para seguir. Lo que tenías en pantalla no se pierde.'}
          </p>
        </div>

        {challenge ? (
          <MfaCodeInput autoFocus required value={code} onChange={setCode} placeholder="123456" />
        ) : (
          <>
            <input type="email" required value={email} onChange={e => setEmail(e.target.value)}
              aria-label="Email" autoComplete="username" className={input} />
            <PasswordInput required autoFocus value={password} onChange={e => setPassword(e.target.value)}
              aria-label="Contraseña" autoComplete="current-password" placeholder="Contraseña" className={input} />
          </>
        )}

        {error && <p className="text-sm text-red-600 dark:text-red-400 text-center">{error}</p>}

        <button type="submit" disabled={loading}
          className="w-full bg-primary-600 hover:bg-primary-700 disabled:opacity-60 text-white font-semibold rounded-xl py-3 transition-colors">
          {loading ? 'Ingresando…' : challenge ? 'Verificar' : 'Ingresar'}
        </button>
        <button type="button" onClick={abandonSession}
          className="w-full text-sm text-gray-500 dark:text-gray-400 hover:underline">
          Entro con Google / ir al login
        </button>
      </form>
    </div>
  )
}
