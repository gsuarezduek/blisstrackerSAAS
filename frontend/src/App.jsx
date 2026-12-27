import { BrowserRouter, Routes, Route, Navigate, useParams, useLocation } from 'react-router-dom'
import { isWorkspaceSubdomain } from './utils/domain'
import { GoogleOAuthProvider } from '@react-oauth/google'
import { AuthProvider, useAuth } from './context/AuthContext'
import { ThemeProvider } from './context/ThemeContext'
import { WorkspaceProvider } from './context/WorkspaceContext'
import { ChatProvider } from './context/ChatContext'
import { ProjectProvider } from './context/ProjectContext'
import { VoiceCallProvider } from './context/VoiceCallContext'
import React from 'react'
import LoadingSpinner from './components/LoadingSpinner'
import WorkspaceSuspendedScreen from './components/WorkspaceSuspendedScreen'
import NotFoundScreen from './components/NotFoundScreen'

class ErrorBoundary extends React.Component {
  state = { error: null }
  static getDerivedStateFromError(err) { return { error: err } }
  componentDidCatch(err, info) { captureError(err, { componentStack: info?.componentStack }) }
  render() {
    if (this.state.error) {
      return (
        <div className="flex flex-col items-center justify-center h-screen bg-gray-50 dark:bg-gray-900 text-center px-4">
          <p className="mb-4"><Icon as={TriangleAlert} size={32} className="inline-block text-amber-500" /></p>
          <p className="text-lg font-semibold text-gray-800 dark:text-white mb-2">Algo salió mal</p>
          <p className="text-sm text-gray-500 dark:text-gray-400 mb-6">{this.state.error.message}</p>
          <button
            onClick={() => window.location.reload()}
            className="px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white text-sm font-medium rounded-xl transition-colors"
          >
            Recargar página
          </button>
        </div>
      )
    }
    return this.props.children
  }
}
import { getWorkspaceSlug } from './api/client'
import GlobalShortcuts from './components/GlobalShortcuts'
import { loginPathFor } from './utils/postLoginPath'
import ForgottenSessionReview from './components/ForgottenSessionReview'
import SessionExpiredModal from './components/SessionExpiredModal'

// Eager: micro-páginas del flujo OAuth/auth (chicas y sensibles a la confiabilidad
// en popups; no queremos un fetch de chunk en medio del handshake).
import OAuthPopup from './pages/OAuthPopup'
import AuthCallback from './pages/AuthCallback'
import OAuthResult from './pages/OAuthResult'
import { TriangleAlert } from 'lucide-react'
import { Icon } from './components/ui/Icon'
import { captureError } from './lib/monitoring'

// Lazy: el resto de las páginas se parte en chunks propios (code splitting). Antes
// TODO viajaba en un único bundle (SuperAdmin 4k líneas, Marketing con sus tabs, EOS…);
// ahora cada visitante baja sólo la ruta que abre. Suspense muestra el spinner mientras
// el chunk carga.
const { lazy } = React

// Envuelve un import dinámico de ruta: si falla bajar el chunk (típicamente porque
// hubo un deploy nuevo mientras la pestaña estaba abierta con el bundle viejo → el
// archivo con el hash anterior ya no existe → "Failed to fetch dynamically imported
// module"), recarga la página UNA vez para tomar el index.html/chunks nuevos. El guard
// por timestamp en sessionStorage evita un loop si el chunk faltara de verdad.
function lazyWithReload(importer) {
  return lazy(() =>
    importer().catch((err) => {
      const KEY  = 'chunkReloadAt'
      const last = Number(sessionStorage.getItem(KEY) || 0)
      const now  = Date.now()
      if (now - last > 10000) {
        sessionStorage.setItem(KEY, String(now))
        window.location.reload()
        return new Promise(() => {})   // no resolver: la página se está recargando
      }
      throw err   // ya recargamos recién y sigue fallando → error real, que lo tome el ErrorBoundary
    })
  )
}

const Login2           = lazyWithReload(() => import('./pages/Login2'))
const Register         = lazyWithReload(() => import('./pages/Register'))
const Dashboard        = lazyWithReload(() => import('./pages/Dashboard'))
const Admin            = lazyWithReload(() => import('./pages/Admin'))
const RRHH             = lazyWithReload(() => import('./pages/RRHH'))
const RealTime         = lazyWithReload(() => import('./pages/RealTime'))
const Reports          = lazyWithReload(() => import('./pages/Reports'))
const Reportes         = lazyWithReload(() => import('./pages/Reportes'))
const Proyectos        = lazyWithReload(() => import('./pages/Proyectos'))
const Juegos           = lazyWithReload(() => import('./pages/Juegos'))
const Chat             = lazyWithReload(() => import('./pages/Chat'))
const ProjectDetail    = lazyWithReload(() => import('./pages/ProjectDetail'))
const ForgotPassword   = lazyWithReload(() => import('./pages/ForgotPassword'))
const ResetPassword    = lazyWithReload(() => import('./pages/ResetPassword'))
const VerifyEmailChange = lazyWithReload(() => import('./pages/VerifyEmailChange'))
const VerifyEmail       = lazyWithReload(() => import('./pages/VerifyEmail'))
const MyProfile        = lazyWithReload(() => import('./pages/MyProfile'))
const UserProfile      = lazyWithReload(() => import('./pages/UserProfile'))
const AgentProfile     = lazyWithReload(() => import('./pages/AgentProfile'))
const Preferences      = lazyWithReload(() => import('./pages/Preferences'))
const Docs             = lazyWithReload(() => import('./pages/Docs'))
const SuperAdmin       = lazyWithReload(() => import('./pages/SuperAdmin'))
const JoinWorkspace    = lazyWithReload(() => import('./pages/JoinWorkspace'))
const Marketing        = lazyWithReload(() => import('./pages/Marketing'))
const Billing          = lazyWithReload(() => import('./pages/Billing'))
const EOS              = lazyWithReload(() => import('./pages/EOS'))
const Gamification     = lazyWithReload(() => import('./pages/Gamification'))
const Ventas           = lazyWithReload(() => import('./pages/Ventas'))
const Contenido        = lazyWithReload(() => import('./pages/Contenido'))
const Calendario       = lazyWithReload(() => import('./pages/Calendario'))
const Finanzas         = lazyWithReload(() => import('./pages/Finanzas'))
const WhatsappProyectos = lazyWithReload(() => import('./pages/WhatsappProyectos'))
const ReportOrClientPortal = lazyWithReload(() => import('./pages/ReportOrClientPortal'))
const ReportPrint      = lazyWithReload(() => import('./pages/ReportPrint'))
const FacturaPrint     = lazyWithReload(() => import('./pages/FacturaPrint'))
const ProposalPublic   = lazyWithReload(() => import('./pages/ProposalPublic'))
const MailingUnsubscribe = lazyWithReload(() => import('./pages/MailingUnsubscribe'))
const MailingSubscription = lazyWithReload(() => import('./pages/MailingSubscription'))
const SharedFolderPublic = lazyWithReload(() => import('./pages/SharedFolderPublic'))
const SharedFilePublic   = lazyWithReload(() => import('./pages/SharedFilePublic'))

// /my-projects/:id → /proyectos/:id, conservando el ?infoTab=, ?task=, ?fileId=… que
// traen los deep-links de notificaciones, del buscador y de los mails.
function RedirectProject() {
  const { id } = useParams()
  const { search, hash } = useLocation()
  return <Navigate to={`/proyectos/${encodeURIComponent(id)}${search}${hash}`} replace />
}

// Validando la sesión. Si el servidor no responde, se dice (y AuthContext reintenta solo).
function AuthPending() {
  const { connectionLost } = useAuth()
  if (!connectionLost) return <LoadingSpinner size="lg" fullPage />
  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-900 px-6">
      <div className="text-center space-y-3" role="status">
        <LoadingSpinner size="lg" />
        <p className="font-medium text-gray-800 dark:text-gray-100">Reintentando conexión…</p>
        <p className="text-sm text-gray-500 dark:text-gray-400">No pudimos comunicarnos con el servidor. Tu sesión sigue abierta.</p>
      </div>
    </div>
  )
}

// Sin sesión: al login, recordando adónde iba (utils/postLoginPath.js).
function LoginRedirect() {
  const location = useLocation()
  return <Navigate to={loginPathFor(location)} replace />
}

function PrivateRoute({ children }) {
  const { user, loading, workspaceSuspended } = useAuth()
  if (loading) return <AuthPending />
  if (workspaceSuspended) return <WorkspaceSuspendedScreen />
  return user ? children : <LoginRedirect />
}

function AdminRoute({ children }) {
  const { user, loading, workspaceSuspended } = useAuth()
  if (loading) return <AuthPending />
  if (workspaceSuspended) return <WorkspaceSuspendedScreen />
  if (!user) return <LoginRedirect />
  if (!user.isAdmin) return <Navigate to="/" replace />
  return children
}

function SuperAdminRoute({ children }) {
  const { user, loading, workspaceSuspended } = useAuth()
  if (loading) return <AuthPending />
  if (workspaceSuspended) return <WorkspaceSuspendedScreen />
  if (!user) return <LoginRedirect />
  if (!user.isSuperAdmin) return <Navigate to="/" replace />
  return children
}

// Módulo Ventas: acceden admins/owners y el equipo comercial (user.isSales).
function SalesRoute({ children }) {
  const { user, loading, workspaceSuspended } = useAuth()
  if (loading) return <AuthPending />
  if (workspaceSuspended) return <WorkspaceSuspendedScreen />
  if (!user) return <LoginRedirect />
  if (!user.isAdmin && !user.isSales) return <Navigate to="/" replace />
  return children
}

// Módulo RRHH: acceden admins/owners y el rol configurable (user.moduleAccess.rrhh).
// A diferencia de EOS/Gamification (estrictamente AdminRoute), RRHH sí es configurable
// por rol — decisión explícita, ver backend/src/lib/moduleAccess.js.
function RRHHRoute({ children }) {
  const { user, loading, workspaceSuspended } = useAuth()
  if (loading) return <AuthPending />
  if (workspaceSuspended) return <WorkspaceSuspendedScreen />
  if (!user) return <LoginRedirect />
  if (!user.isAdmin && !user.moduleAccess?.rrhh) return <Navigate to="/" replace />
  return children
}

// Módulo Finanzas: acceden admins/owners y el rol configurable (user.moduleAccess.finanzas).
// Mismo criterio que RRHH (dato sensible, opt-in explícito por rol) — a
// diferencia de EOS/Gamification.
function FinanceRoute({ children }) {
  const { user, loading, workspaceSuspended } = useAuth()
  if (loading) return <AuthPending />
  if (workspaceSuspended) return <WorkspaceSuspendedScreen />
  if (!user) return <LoginRedirect />
  if (!user.isAdmin && !user.moduleAccess?.finanzas) return <Navigate to="/" replace />
  return children
}

// WhatsApp por proyecto: acceso por rol al módulo `whatsapp_proyectos` (el flag del
// workspace lo revisa la página). Mismo patrón que FinanceRoute.
function WhatsappProyectosRoute({ children }) {
  const { user, loading, workspaceSuspended } = useAuth()
  if (loading) return <AuthPending />
  if (workspaceSuspended) return <WorkspaceSuspendedScreen />
  if (!user) return <LoginRedirect />
  if (!user.isAdmin && !user.moduleAccess?.whatsapp_proyectos) return <Navigate to="/" replace />
  return children
}

// La raíz del subdominio de un workspace es el Dashboard. En el host de la app
// (app.blisstracker.app) no hay workspace en el hostname: antes acá se mostraba la
// landing, que ahora vive en el sitio público (otro dominio), así que se entra por el
// login central — que es el que lista los workspaces de la persona y cruza al subdominio
// que elija (ver utils/authHandoff.js).
function RootPage() {
  if (!isWorkspaceSubdomain()) return <Navigate to="/login" replace />
  return <PrivateRoute><Dashboard /></PrivateRoute>
}

export default function App() {
  return (
    <ErrorBoundary>
    <GoogleOAuthProvider clientId={import.meta.env.VITE_GOOGLE_CLIENT_ID}>
    <ThemeProvider>
    <WorkspaceProvider>
    <AuthProvider>
    <ProjectProvider>
    <ChatProvider>
    <VoiceCallProvider>
      <BrowserRouter future={{ v7_relativeSplatPath: true, v7_startTransition: true }}>
        <React.Suspense fallback={<LoadingSpinner size="lg" fullPage />}>
        <Routes>
          <Route path="/login"    element={<Login2     />} />
          <Route path="/register" element={<Register   />} />
          <Route path="/oauth"        element={<OAuthPopup    />} />
          <Route path="/auth"         element={<AuthCallback  />} />
          <Route path="/oauth-result" element={<OAuthResult   />} />
          <Route path="/report/:token" element={<ReportOrClientPortal />} />
          <Route path="/report-print/:printToken" element={<ReportPrint />} />
          <Route path="/finanzas/factura-print/:printToken" element={<FacturaPrint />} />
          <Route path="/proposal/:token" element={<ProposalPublic />} />
          <Route path="/baja/:token" element={<MailingUnsubscribe />} />
          <Route path="/suscripcion" element={<MailingSubscription />} />
          <Route path="/confirmar-suscripcion/:token" element={<MailingSubscription />} />
          <Route path="/shared-folder/:token" element={<SharedFolderPublic />} />
          <Route path="/shared-file/:token" element={<SharedFilePublic />} />
          <Route path="/join"     element={<JoinWorkspace />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/verify-email-change" element={<VerifyEmailChange />} />
          <Route path="/verify-email" element={<VerifyEmail />} />
          <Route path="/" element={<RootPage />} />
          <Route path="/reportes"  element={<PrivateRoute><Reportes  /></PrivateRoute>} />
          <Route path="/proyectos" element={<PrivateRoute><Proyectos /></PrivateRoute>} />
          <Route path="/proyectos/:id" element={<PrivateRoute><ProjectDetail /></PrivateRoute>} />
          {/* Rutas viejas: quedan para siempre. Circulan en mails ya enviados, en
              notificaciones y en links de archivos compartidos; sin esto el catch-all
              de abajo se los comería mandándolos al Dashboard, perdiendo el proyecto. */}
          <Route path="/my-reports"      element={<Navigate to="/reportes" replace />} />
          <Route path="/my-projects"     element={<Navigate to="/proyectos" replace />} />
          <Route path="/my-projects/:id" element={<RedirectProject />} />
          <Route path="/profile"      element={<PrivateRoute><MyProfile    /></PrivateRoute>} />
          <Route path="/users/:id"    element={<PrivateRoute><UserProfile  /></PrivateRoute>} />
          <Route path="/agentes/:id" element={<PrivateRoute><AgentProfile /></PrivateRoute>} />
          <Route path="/preferences"  element={<PrivateRoute><Preferences  /></PrivateRoute>} />
          <Route path="/docs"         element={<PrivateRoute><Docs         /></PrivateRoute>} />
          <Route path="/realtime"   element={<PrivateRoute><RealTime  /></PrivateRoute>} />
          <Route path="/marketing"  element={<PrivateRoute><Marketing /></PrivateRoute>} />
          <Route path="/contenido"  element={<PrivateRoute><Contenido /></PrivateRoute>} />
          <Route path="/calendario" element={<PrivateRoute><Calendario /></PrivateRoute>} />
          {/* Juegos es para cualquier miembro; /admin/gamification sigue siendo el CRUD. */}
          <Route path="/juegos"     element={<PrivateRoute><Juegos /></PrivateRoute>} />
          {/* Dos rutas explícitas (no splat) para que useParams().slug quede limpio. */}
          <Route path="/chat"       element={<PrivateRoute><Chat /></PrivateRoute>} />
          <Route path="/chat/:slug" element={<PrivateRoute><Chat /></PrivateRoute>} />
          <Route path="/finanzas"   element={<FinanceRoute><Finanzas /></FinanceRoute>} />
          <Route path="/whatsapp"   element={<WhatsappProyectosRoute><WhatsappProyectos /></WhatsappProyectosRoute>} />
          <Route path="/billing"    element={<PrivateRoute><Billing  /></PrivateRoute>} />
          <Route path="/reports"             element={<AdminRoute><Reports      /></AdminRoute>} />
          <Route path="/superadmin" element={<SuperAdminRoute><SuperAdmin /></SuperAdminRoute>} />
          <Route path="/admin"              element={<AdminRoute><Admin        /></AdminRoute>} />
          <Route path="/admin/rrhh"         element={<RRHHRoute><RRHH /></RRHHRoute>} />
          <Route path="/admin/eos"          element={<AdminRoute><EOS /></AdminRoute>} />
          <Route path="/admin/gamification" element={<AdminRoute><Gamification /></AdminRoute>} />
          <Route path="/ventas"       element={<SalesRoute><Ventas /></SalesRoute>} />
          <Route path="/admin/ventas" element={<AdminRoute><Ventas /></AdminRoute>} />
          <Route path="*" element={<NotFoundScreen />} />
        </Routes>
        </React.Suspense>
        <GlobalShortcuts />
        <ForgottenSessionReview />
        <SessionExpiredModal />
      </BrowserRouter>
    </VoiceCallProvider>
    </ChatProvider>
    </ProjectProvider>
    </AuthProvider>
    </WorkspaceProvider>
    </ThemeProvider>
    </GoogleOAuthProvider>
    </ErrorBoundary>
  )
}
