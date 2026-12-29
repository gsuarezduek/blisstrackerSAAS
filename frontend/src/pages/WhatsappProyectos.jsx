import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { MessageCircle, Search, X } from 'lucide-react'
import api from '../api/client'
import { useFeatureFlag } from '../hooks/useFeatureFlag'
import { useAuth } from '../context/AuthContext'
import { useActiveProject } from '../context/ProjectContext'
import { ProjectWhatsappScope, useWhatsappScope } from '../context/WhatsappScopeContext'
import { connectSocket } from '../lib/socket'
import Navbar from '../components/Navbar'
import LoadingSpinner from '../components/LoadingSpinner'
import { Icon } from '../components/ui/Icon'
import WhatsappTab from '../components/ventas/WhatsappTab'
import WhatsappConversationList, { CONVERSATION_FILTERS } from '../components/ventas/WhatsappConversationList'
import { WhatsappBotConfigEditor } from '../components/ventas/WhatsappBotConfigModal'
import WhatsappConnectForm from '../components/ventas/WhatsappConnectForm'
import WhatsappTemplateManager from '../components/ventas/WhatsappTemplateManager'
import WhatsappHealthBanner from '../components/ventas/WhatsappHealthBanner'
import WhatsappAppActivityBanner from '../components/ventas/WhatsappAppActivityBanner'

// WhatsApp por proyecto (/whatsapp): un número y un bot por cliente, con su
// bandeja. Sección propia, no dentro de Marketing. Tres llaves: el flag del
// workspace `whatsapp_proyectos` (acá), el acceso por rol (WhatsappProyectosRoute
// en App.jsx) y la sección prendida en el proyecto (ficha → Ajustes; un proyecto
// apagado no aparece en el selector). Ver "WhatsApp por proyecto" en
// docs/claude/whatsapp.md.
//
// URL: ?projectId=<id> (vacío = "Todos los proyectos", la bandeja unificada),
// &tab=bandeja|bot|config y &conversation=<id> (lo consume WhatsappTab: la campana
// abre un chat directo).

const TABS = [
  { key: 'bandeja', label: 'Bandeja' },
  { key: 'bot',     label: 'Bot' },
  { key: 'config',  label: 'Configuración' },
]

export default function WhatsappProyectos() {
  const { enabled, loading: flagLoading } = useFeatureFlag('whatsapp_proyectos')
  const [searchParams, setSearchParams] = useSearchParams()
  const { activeProject, setActiveProject } = useActiveProject()
  const [projects, setProjects] = useState(null)

  const projectId = searchParams.get('projectId') || ''
  const tab = TABS.some(t => t.key === searchParams.get('tab')) ? searchParams.get('tab') : 'bandeja'

  useEffect(() => {
    if (!enabled) return
    // Solo las cuentas con WhatsApp prendido (true explícito: es la única sección
    // que arranca apagada) y que la persona puede abrir.
    api.get('/projects')
      .then(r => setProjects(r.data.filter(p => !p.locked && p.whatsappEnabled === true)))
      .catch(() => setProjects([]))
  }, [enabled])

  const setParams = useCallback((patch) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === undefined || v === '') next.delete(k)
        else next.set(k, String(v))
      }
      return next
    })
  }, [setSearchParams])

  // El proyecto fijado (ProjectContext) se adopta solo si tiene WhatsApp prendido.
  const adopted = useRef(false)
  useEffect(() => {
    if (adopted.current || !projects) return
    adopted.current = true
    if (projectId || !activeProject?.whatsappEnabled) return
    if (projects.some(p => p.id === activeProject.id)) setParams({ projectId: activeProject.id })
  }, [projects, projectId, activeProject, setParams])

  // Un link viejo (o un proyecto que se apagó) vuelve a "Todos".
  useEffect(() => {
    if (!projects || !projectId) return
    if (!projects.some(p => String(p.id) === projectId)) setParams({ projectId: null, tab: null })
  }, [projects, projectId, setParams])

  function selectProject(id) {
    const p = projects?.find(x => String(x.id) === String(id))
    if (p) setActiveProject(p)
    setParams({ projectId: id || null, conversation: null })
  }

  if (flagLoading) return <Page><LoadingSpinner size="sm" className="py-16" /></Page>
  if (!enabled) {
    return (
      <Page>
        <EmptyCard title="WhatsApp no está habilitado" text="Este workspace todavía no tiene el módulo de WhatsApp por proyecto." />
      </Page>
    )
  }
  if (!projects) return <Page><LoadingSpinner size="sm" className="py-16" /></Page>

  return (
    <Page>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <h1 className="text-xl font-bold text-gray-900 dark:text-white">WhatsApp</h1>
        {projects.length > 0 && (
          <select
            value={projectId}
            onChange={e => selectProject(e.target.value)}
            className="px-3 py-2 text-sm rounded-xl border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
            aria-label="Proyecto"
          >
            <option value="">Todos los proyectos</option>
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
      </div>

      {projects.length === 0 ? (
        <EmptyCard
          title="Ningún proyecto tiene WhatsApp prendido"
          text="Cada proyecto activa su propio WhatsApp desde la ficha del proyecto → Ajustes → Secciones de la cuenta. Prenderlo no conecta nada: habilita entrenar el bot y conectar el número del cliente."
        />
      ) : !projectId ? (
        <AllProjectsInbox projects={projects} onOpen={(pid, conversationId) => {
          selectProject(pid)
          setParams({ projectId: pid, tab: 'bandeja', conversation: conversationId })
        }} />
      ) : (
        <ProjectWhatsapp key={projectId} projectId={Number(projectId)} tab={tab} onTab={t => setParams({ tab: t === 'bandeja' ? null : t })} />
      )}
    </Page>
  )
}

// Como el resto de las pantallas: barra lateral (Navbar) + contenido.
function Page({ children }) {
  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <Navbar />
      <main className="max-w-7xl mx-auto px-4 py-6">{children}</main>
    </div>
  )
}

function EmptyCard({ title, text, children }) {
  return (
    <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl p-8 text-center">
      <p className="mb-4"><Icon as={MessageCircle} size={40} className="inline-block text-gray-300 dark:text-gray-600" /></p>
      <h3 className="text-lg font-bold text-gray-900 dark:text-white mb-2">{title}</h3>
      <p className="text-sm text-gray-500 dark:text-gray-400 max-w-md mx-auto">{text}</p>
      {children}
    </div>
  )
}

// ── Un proyecto ─────────────────────────────────────────────────────────────

function ProjectWhatsapp({ projectId, tab, onTab }) {
  const [access, setAccess] = useState(null)

  useEffect(() => {
    api.get(`/whatsapp-proyectos/projects/${projectId}/access`)
      .then(({ data }) => setAccess(data))
      .catch(() => setAccess({ canConfigure: false }))
  }, [projectId])

  if (!access) return <LoadingSpinner size="sm" className="py-10" />

  return (
    <ProjectWhatsappScope projectId={projectId} canConfigure={access.canConfigure}>
      <div className="flex items-center gap-1 mb-3 border-b border-gray-200 dark:border-gray-700">
        {TABS.map(t => (
          <button
            key={t.key}
            onClick={() => onTab(t.key)}
            className={`px-3 py-2 text-sm font-medium border-b-2 -mb-px ${
              tab === t.key
                ? 'border-primary-500 text-primary-700 dark:text-primary-400'
                : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'bandeja' && <WhatsappTab showToolbarActions={false} />}
      {tab === 'bot' && <ProjectBotPanel />}
      {tab === 'config' && <ProjectWhatsappSettings />}
    </ProjectWhatsappScope>
  )
}

// Pestaña Bot: quien puede configurar ve el formulario completo en la página
// (personalidad, documentos, horario, reglas, modelo, tope, playground: el mismo
// de Ventas, que allá se abre en un modal); el resto ve el resumen.
// La config es por ámbito, no por número: se entrena y se prueba antes de conectar.
function ProjectBotPanel() {
  const { basePath, canConfigure } = useWhatsappScope()
  const [config, setConfig] = useState(null)
  const [models, setModels] = useState([])
  // Se suma al descartar cambios: vuelve a montar el formulario con lo guardado.
  const [formKey, setFormKey] = useState(0)
  const [error, setError] = useState(null)

  useEffect(() => {
    api.get(`${basePath}/bot`)
      .then(({ data }) => setConfig(data))
      .catch(err => setError(err.response?.data?.error || 'No se pudo cargar el bot'))
    // Solo para el nombre del modelo: si falla, se muestra la clave.
    api.get(`${basePath}/bot/models`).then(({ data }) => setModels(data?.models || [])).catch(() => {})
  }, [basePath])

  if (error) return <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
  if (!config) return <LoadingSpinner size="sm" className="py-10" />

  const intro = (
    <p className="text-xs text-gray-500 dark:text-gray-400">
      El bot de este proyecto es propio: su personalidad, sus documentos y sus reglas no se mezclan con los de Ventas ni con los de otros clientes.
      Se puede entrenar y probar antes de conectar el número.
    </p>
  )

  if (canConfigure) {
    return (
      <div className="space-y-3">
        {intro}
        <WhatsappBotConfigEditor
          key={formKey}
          inline
          config={config}
          onClose={() => setFormKey(k => k + 1)}
          onSaved={setConfig}
        />
      </div>
    )
  }

  const modelLabel = models.find(m => m.key === config.model)?.name || config.model || 'el de por defecto'

  return (
    <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-gray-900 dark:text-white">
            Bot {config.enabled ? <span className="text-green-600 dark:text-green-400">activo</span> : <span className="text-gray-400">apagado</span>}
          </p>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
            Modelo: {modelLabel}
            {config.scheduleMode === 'hours' ? ' · Responde en horario de atención' : ' · Responde siempre'}
            {config.monthlyCostCapUsd != null ? ` · Tope mensual USD ${Number(config.monthlyCostCapUsd).toLocaleString('es-AR')}` : ''}
          </p>
        </div>
        <p className="text-xs text-gray-400 dark:text-gray-500 max-w-xs">Lo configura el equipo del proyecto o un admin.</p>
      </div>
      {intro}
    </div>
  )
}

// Pestaña Configuración: el número (conectar, editar, desconectar), la salud del
// webhook, el aviso de ecos, las plantillas y el consumo del mes.
function ProjectWhatsappSettings() {
  const { basePath, canManageNumber, canConfigure } = useWhatsappScope()
  const [account, setAccount] = useState(undefined)
  const [botConfig, setBotConfig] = useState(null)
  const [usage, setUsage] = useState(null)
  const [showConnect, setShowConnect] = useState(false)
  const [showTemplates, setShowTemplates] = useState(false)
  const [error, setError] = useState(null)

  const load = useCallback(() => {
    api.get(`${basePath}/account`).then(({ data }) => setAccount(data)).catch(() => setAccount(null))
    api.get(`${basePath}/bot`).then(({ data }) => setBotConfig(data)).catch(() => {})
    api.get(`${basePath}/bot/usage`).then(({ data }) => setUsage(data)).catch(() => {})
  }, [basePath])
  useEffect(() => { load() }, [load])

  async function disconnect() {
    if (!window.confirm('¿Desconectar este número? Las conversaciones quedan guardadas, pero no se les puede responder hasta volver a conectarlo.')) return
    setError(null)
    try {
      await api.delete(`${basePath}/account`)
      setAccount(null)
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo desconectar el número')
    }
  }

  if (account === undefined) return <LoadingSpinner size="sm" className="py-10" />

  // Ecos: si la regla de retirarse está prendida pero nunca llegó un mensaje
  // mandado desde el celular, lo más probable es que el WABA no tenga suscripto
  // smb_message_echoes (backend: hasReceivedEcho en GET /account).
  const echoWarning = account && botConfig?.stopOnHumanReply && account.hasReceivedEcho === false

  return (
    <div className="space-y-4">
      <section className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl overflow-hidden">
        <div className="p-5 flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wide">Número</p>
            {account ? (
              <>
                <p className="text-sm font-medium text-gray-900 dark:text-white mt-1">{account.displayPhoneNumber || account.phoneNumberId}</p>
                {!account.pluginId && <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">Falta el Plugin ID: no se puede responder.</p>}
              </>
            ) : (
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">Todavía no hay un número conectado.</p>
            )}
          </div>
          {canManageNumber && (
            <div className="flex items-center gap-2">
              <button onClick={() => setShowConnect(true)} className="px-3 py-1.5 text-sm font-medium text-white bg-primary-600 hover:bg-primary-700 rounded-xl">
                {account ? 'Editar' : 'Conectar número'}
              </button>
              {account && (
                <button onClick={disconnect} className="px-3 py-1.5 text-sm text-gray-500 hover:text-red-600 dark:text-gray-400 dark:hover:text-red-400">
                  Desconectar
                </button>
              )}
            </div>
          )}
        </div>
        {account && <WhatsappHealthBanner account={account} />}
        {account && <WhatsappAppActivityBanner account={account} onConfirmed={(data) => setAccount(a => ({ ...a, ...data }))} />}
        {echoWarning && (
          <p className="mx-5 mb-4 text-xs rounded-xl px-3 py-2 bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60">
            Las respuestas desde el celular no están llegando; el bot puede pisarse con tu equipo. Revisá que el WABA tenga suscripto el evento <code>smb_message_echoes</code>.
          </p>
        )}
        {error && <p className="mx-5 mb-4 text-sm text-red-600 dark:text-red-400">{error}</p>}
      </section>

      {account && (
        <section className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl p-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wide">Plantillas</p>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Las del número del cliente: son las únicas que sirven para retomar un chat pasadas las 24 h.</p>
          </div>
          <button onClick={() => setShowTemplates(true)} className="px-3 py-1.5 text-sm text-primary-700 dark:text-primary-400 bg-primary-50 dark:bg-primary-900/20 hover:bg-primary-100 dark:hover:bg-primary-900/40 rounded-xl">
            {canConfigure ? 'Ver y sincronizar' : 'Ver'}
          </button>
        </section>
      )}

      <section className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl p-5">
        <p className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wide">Consumo del mes</p>
        {usage ? (
          <div className="grid grid-cols-2 gap-4 mt-2">
            <UsageFigure label="IA del bot" value={usage.ai?.cost?.total} />
            <UsageFigure label="Meta (estimado)" value={usage.meta?.totalUsd} />
          </div>
        ) : (
          <p className="text-sm text-gray-400 mt-2">Sin datos todavía.</p>
        )}
        <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-2">El modelo y el tope mensual se eligen en la pestaña Bot.</p>
      </section>

      {showConnect && (
        <WhatsappConnectForm
          initialAccount={account || undefined}
          onClose={() => setShowConnect(false)}
          onConnected={(acc) => { setShowConnect(false); setAccount(acc); load() }}
        />
      )}
      {showTemplates && <WhatsappTemplateManager onClose={() => setShowTemplates(false)} />}
    </div>
  )
}

function UsageFigure({ label, value }) {
  const n = Number(value)
  return (
    <div>
      <p className="text-xs text-gray-500 dark:text-gray-400">{label}</p>
      <p className="text-lg font-semibold text-gray-900 dark:text-white">
        USD {Number.isFinite(n) ? n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '0,00'}
      </p>
    </div>
  )
}

// ── Todos los proyectos ─────────────────────────────────────────────────────

// Bandeja unificada (GET /whatsapp-proyectos/conversations): solo para listar.
// Cada fila trae su proyecto; abrirla lleva a la bandeja de ese proyecto.
function AllProjectsInbox({ onOpen }) {
  const { user } = useAuth()
  const [conversations, setConversations] = useState(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [now, setNow] = useState(() => Date.now())
  const searchRef = useRef('')
  searchRef.current = search

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60 * 1000)
    return () => clearInterval(t)
  }, [])

  const load = useCallback(async () => {
    const q = searchRef.current.trim()
    try {
      const { data } = await api.get('/whatsapp-proyectos/conversations', { params: q ? { q } : {} })
      setConversations(data)
    } catch {
      setConversations(c => c ?? [])
    }
  }, [])

  useEffect(() => {
    const t = setTimeout(load, search ? 300 : 0)
    return () => clearTimeout(t)
  }, [search, load])

  // Cualquier movimiento en el WhatsApp de un proyecto recarga la lista (los de
  // Ventas no: traen projectId null).
  useEffect(() => {
    const socket = connectSocket()
    if (!socket || !user) return
    const onEvent = (payload) => { if (payload?.projectId != null) load() }
    const events = ['whatsapp:message', 'whatsapp:read', 'whatsapp:messages-removed']
    for (const e of events) socket.on(e, onEvent)
    return () => { for (const e of events) socket.off(e, onEvent) }
  }, [load, user])

  if (!conversations) return <LoadingSpinner size="sm" className="py-10" />

  const activeFilter = CONVERSATION_FILTERS.find(f => f.key === filter) || CONVERSATION_FILTERS[0]
  const counts = Object.fromEntries(CONVERSATION_FILTERS.map(f => [f.key, conversations.filter(c => f.match(c, now)).length]))
  const visible = conversations.filter(c => activeFilter.match(c, now))
  const byId = new Map(conversations.map(c => [c.id, c]))

  return (
    <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl overflow-hidden max-w-2xl">
      <div className="px-3 py-2 border-b border-gray-100 dark:border-gray-700 relative">
        <span className="absolute inset-y-0 left-5 flex items-center text-gray-400 pointer-events-none"><Icon as={Search} size={14} /></span>
        <input
          type="text"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Buscar en los chats de todos los proyectos..."
          className="w-full pl-8 pr-7 py-1.5 text-sm rounded-lg border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700/50 text-gray-800 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-primary-500"
        />
        {search && (
          <button onClick={() => setSearch('')} className="absolute inset-y-0 right-5 flex items-center text-gray-400 hover:text-gray-600" title="Limpiar búsqueda">
            <Icon as={X} size={16} />
          </button>
        )}
      </div>
      <div className="px-3 py-2 border-b border-gray-100 dark:border-gray-700 flex items-center gap-1.5 flex-wrap">
        {CONVERSATION_FILTERS.map(f => (
          <button
            key={f.key}
            title={f.title}
            onClick={() => setFilter(f.key)}
            className={`text-xs px-2.5 py-1 rounded-full font-medium inline-flex items-center gap-1 ${
              filter === f.key
                ? 'bg-primary-100 dark:bg-primary-900/30 text-primary-700 dark:text-primary-400'
                : 'bg-gray-100 dark:bg-gray-700/50 text-gray-500 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700'
            }`}
          >
            {f.label}
            {f.key !== 'all' && counts[f.key] > 0 && <span className="text-[10px] font-bold">{counts[f.key]}</span>}
          </button>
        ))}
      </div>
      <div className="max-h-[70vh] overflow-y-auto">
        <WhatsappConversationList
          conversations={visible}
          filter={filter}
          now={now}
          activeId={null}
          search={search}
          onSelect={(id) => {
            const c = byId.get(id)
            if (c?.project?.id) onOpen(c.project.id, id)
          }}
        />
      </div>
    </div>
  )
}
