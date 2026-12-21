import { createContext, useContext, useState, useEffect } from 'react'
import api from '../api/client'
import { clearAllActiveProjects } from './ProjectContext'
import { handoffUrl } from '../utils/authHandoff'
import { startSessionRefresh } from '../lib/sessionRefresh'

const AuthContext = createContext(null)

// Clave en localStorage del modo "ver como miembro" (por usuario)
const viewAsMemberKey = userId => `viewAsMember_${userId}`

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(true)
  // Un admin puede previsualizar la app "como un miembro normal" sin perder su rol real.
  const [viewAsMember, setViewAsMember] = useState(false)
  // Workspace suspendido/cancelado: /auth/me devuelve 402 WORKSPACE_SUSPENDED para
  // cualquier miembro (no sólo escrituras). No es un token inválido — no lo borramos.
  const [workspaceSuspended, setWorkspaceSuspended] = useState(false)

  // Sin respuesta del servidor (red caída, 5xx) al validar el token: no es una sesión
  // inválida. Se conserva el token, las rutas muestran "Reintentando conexión" y se
  // reintenta solo (cada vez más espaciado, y apenas vuelve la red). Solo un 401
  // real cierra la sesión (auditoría 6.3).
  const [connectionLost, setConnectionLost] = useState(false)

  useEffect(() => {
    if (!localStorage.getItem('token')) { setLoading(false); return }
    let cancelled = false
    let timer = null
    let attempt = 0

    function check() {
      clearTimeout(timer)
      // skipAuthRedirect: un 401 acá es un token viejo de otra visita — no hay nada en
      // pantalla que conservar, así que va al login de siempre (no al modal de reingreso).
      api.get('/auth/me', { skipAuthRedirect: true })
        .then(r => {
          if (cancelled) return
          setUser(r.data); setConnectionLost(false); setLoading(false)
        })
        .catch(err => {
          if (cancelled) return
          const status = err.response?.status
          if (err.response?.data?.code === 'WORKSPACE_SUSPENDED') {
            setWorkspaceSuspended(true); setConnectionLost(false); setLoading(false)
          } else if (status && status < 500) {
            if (status === 401) localStorage.removeItem('token')
            setConnectionLost(false); setLoading(false)
          } else {
            // Red o 5xx: seguir "cargando" y reintentar.
            setConnectionLost(true)
            attempt += 1
            timer = setTimeout(check, Math.min(30000, 2000 * 2 ** (attempt - 1)))
          }
        })
    }
    function onOnline() { attempt = 0; check() }

    check()
    window.addEventListener('online', onOnline)
    return () => { cancelled = true; clearTimeout(timer); window.removeEventListener('online', onOnline) }
  }, [])

  // Renovación silenciosa del token mientras haya sesión y actividad (lib/sessionRefresh.js).
  useEffect(() => {
    if (!user?.id) return
    return startSessionRefresh()
  }, [user?.id])

  // Recupera la preferencia de "ver como miembro" cuando se conoce el usuario.
  useEffect(() => {
    if (user?.id) {
      setViewAsMember(localStorage.getItem(viewAsMemberKey(user.id)) === 'true')
    } else {
      setViewAsMember(false)
    }
  }, [user?.id])

  // Sincroniza sesión entre pestañas: el evento `storage` sólo dispara en las pestañas
  // que NO hicieron el cambio, así que esto refleja acá un logout/login hecho en otra.
  useEffect(() => {
    function handleStorage(e) {
      if (e.key !== 'token') return
      if (!e.newValue) {
        setUser(null)
        return
      }
      if (e.newValue !== e.oldValue) {
        api.get('/auth/me').then(r => setUser(r.data)).catch(() => setUser(null))
      }
    }
    window.addEventListener('storage', handleStorage)
    return () => window.removeEventListener('storage', handleStorage)
  }, [])

  // Suspensión detectada en una llamada posterior al chequeo inicial (ej. la pestaña
  // ya estaba abierta cuando el workspace pasó a suspendido/cancelado).
  useEffect(() => {
    function onWorkspaceSuspended() { setWorkspaceSuspended(true) }
    window.addEventListener('bliss:workspace-suspended', onWorkspaceSuspended)
    return () => window.removeEventListener('bliss:workspace-suspended', onWorkspaceSuspended)
  }, [])

  // Camino de login desde un subdominio (manda X-Workspace vía `api`). Hoy NO
  // tiene consumidores — Login2.jsx hace el login contra el dominio raíz con
  // axios directo y AuthCallback entra por loginWithToken —, pero si se vuelve a
  // usar tiene que respetar el 2FA: con `mfaRequired` no hay token todavía y
  // guardarlo igual dejaría `"undefined"` en localStorage. Quien lo llame tiene
  // que resolver el código contra POST /auth/mfa/verify.
  async function login(email, password) {
    const { data } = await api.post('/auth/login', { email, password })
    if (data.mfaRequired) return data
    localStorage.setItem('token', data.token)
    // Fetch /auth/me para obtener el perfil completo (incl. isSuperAdmin)
    const meRes = await api.get('/auth/me').catch(() => ({ data: data.user }))
    setUser(meRes.data)
    return meRes.data
  }

  // Con googleId ya vinculado no hay segundo factor. Si el match fue solo por email
  // y la cuenta tiene 2FA, el backend responde mfaRequired y todavía no hay token.
  async function loginWithGoogle(credential) {
    const { data } = await api.post('/auth/google', { credential })
    if (data.mfaRequired) return data
    localStorage.setItem('token', data.token)
    const meRes = await api.get('/auth/me').catch(() => ({ data: data.user }))
    setUser(meRes.data)
    return meRes.data
  }

  // Recibe un JWT ya obtenido (ej: desde AuthCallback o popup de OAuth)
  async function loginWithToken(token, userData) {
    localStorage.setItem('token', token)
    // Fetch /auth/me para obtener el perfil completo (incl. isSuperAdmin)
    const meRes = await api.get('/auth/me').catch(() => ({ data: userData }))
    setUser(meRes.data)
  }

  // Cambia al usuario a otro workspace: obtiene un nuevo JWT y redirige al subdominio
  async function switchWorkspace(targetSlug) {
    const { data } = await api.post('/auth/switch-workspace', { targetSlug })
    window.location.assign(await handoffUrl(targetSlug, data.token))
  }

  function logout() {
    api.post('/auth/logout').catch(() => {})
    localStorage.removeItem('token')
    localStorage.removeItem('workspaceSlug')
    clearAllActiveProjects()
    setUser(null)
  }

  function updateUser(updates) {
    setUser(prev => ({ ...prev, ...updates }))
  }

  // Alterna entre la vista de admin y la vista "como miembro normal" (persistente).
  function toggleViewAsMember() {
    setViewAsMember(prev => {
      const next = !prev
      if (user?.id) localStorage.setItem(viewAsMemberKey(user.id), String(next))
      return next
    })
  }

  // Rol admin real (sin importar el modo de previsualización).
  const realIsAdmin = user?.isAdmin === true
  // Mientras un admin previsualiza como miembro, la app entera ve isAdmin=false:
  // esto se propaga a las rutas admin, el Navbar y toda página que lea user.isAdmin.
  const effectiveUser = user && realIsAdmin && viewAsMember
    ? { ...user, isAdmin: false }
    : user

  return (
    <AuthContext.Provider value={{
      user: effectiveUser, loading, login, loginWithGoogle, loginWithToken,
      switchWorkspace, logout, updateUser,
      realIsAdmin, viewAsMember, toggleViewAsMember,
      workspaceSuspended, connectionLost,
    }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => useContext(AuthContext)
