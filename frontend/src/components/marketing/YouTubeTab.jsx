import { useState, useEffect, useCallback } from 'react'
import api from '../../api/client'
import { confirmGoogleDisconnect } from '../../lib/googleDisconnect'
import RrssAdvisorPanel from './RrssAdvisorPanel'
import LoadingSpinner from '../LoadingSpinner'
import FunLoader from './networks/FunLoader'
import { YOUTUBE_LOADING_MESSAGES } from './networks/loadingMessages'
import { BRANDS } from './networks/brands'
import { fmtInt as fmtNum, fmtK, engColor, engLabel, subtractDays, todayAR, monthLabel, FOLLOWER_FILTERS } from './networks/format'
import { LineChart, MonthNav, KpiCard, AudienceCard } from './networks/ui'
import ConnectScreen, { OAuthMethod, ExpiredNotice } from './networks/ConnectScreen'
import AccountHeader, { AccountBio } from './networks/AccountHeader'
import CrossProjectNetworkPanel from './networks/CrossProjectNetworkPanel'
import { Eye, Heart, MessageCircle, TriangleAlert } from 'lucide-react'
import { Icon } from '../ui/Icon'

const BRAND = BRANDS.youtube
const RED = BRAND.color

// OAuth de Google con el scope youtube.readonly (mismo callback que GA4/GSC).
const authUrl = projectId => () =>
  api.get('/marketing/integrations/google/auth-url', { params: { projectId, type: 'google_youtube' } }).then(r => r.data.url)

// Lo exige la YouTube API Services Developer Policy III.A.1: al conectar, el usuario
// acepta los Términos de Servicio de YouTube, y hay que linkearlos junto con la
// Política de Privacidad de Google y la nuestra.
const LEGAL_LINK = 'underline hover:text-gray-700 dark:hover:text-gray-200'
export function YouTubeTermsNote() {
  return (
    <p className="mt-3 text-[11px] leading-snug text-gray-400">
      Al conectar aceptás los{' '}
      <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer" className={LEGAL_LINK}>Términos de Servicio de YouTube</a>
      {' '}y la{' '}
      <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer" className={LEGAL_LINK}>Política de Privacidad de Google</a>.
      {' '}Cómo usamos estos datos:{' '}
      <a href="https://blisstracker.app/privacidad" target="_blank" rel="noopener noreferrer" className={LEGAL_LINK}>nuestra Política de Privacidad</a>.
    </p>
  )
}

function ConnectPrompt({ projectId, onConnected }) {
  return (
    <ConnectScreen brand={BRAND} title="Conectá el canal de YouTube"
      subtitle="Suscriptores, vistas del mes, videos y shorts publicados y engagement."
      methods={[{
        key: 'official', title: 'Conexión oficial (Google)',
        description: 'Autorizá con la cuenta de Google dueña del canal. Solo lectura.',
        body: (
          <>
            <OAuthMethod brand={BRAND} getAuthUrl={authUrl(projectId)} onConnected={onConnected} cta="Conectar con Google" />
            <YouTubeTermsNote />
          </>
        ),
      }]}
    />
  )
}

// ── TOP del mes ───────────────────────────────────────────────────────────────

function TopVideoCard({ video, rank, category }) {
  if (!video) return (
    <div className="bg-white dark:bg-gray-800 border border-dashed border-gray-200 dark:border-gray-700 rounded-xl p-4 flex flex-col items-center justify-center gap-2 min-h-[160px]">
      <p className="text-xs text-gray-400 text-center">Sin videos este mes</p>
    </div>
  )
  return (
    <a href={video.url ?? '#'} target="_blank" rel="noopener noreferrer"
      className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl overflow-hidden flex flex-col group hover:border-red-300 dark:hover:border-red-700 transition-colors">
      <div className="relative aspect-video bg-gray-100 dark:bg-gray-700">
        {video.coverUrl
          ? <img src={video.coverUrl} alt="" className="w-full h-full object-cover" loading="lazy" />
          : <div className="w-full h-full bg-gradient-to-br from-gray-800 to-gray-900" />
        }
        <div className="absolute top-2 left-2 w-6 h-6 rounded-full bg-black/60 text-white text-xs font-bold flex items-center justify-center">{rank}</div>
        {video.isShort && <span className="absolute bottom-2 right-2 text-[9px] bg-black/70 text-white px-1.5 py-0.5 rounded-full font-semibold">SHORT</span>}
      </div>
      <div className="p-3 space-y-1.5">
        <p className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: RED }}>{category}</p>
        <div className="flex items-center gap-3 text-xs text-gray-600 dark:text-gray-400">
          {video.viewCount    != null && <span>▶ {fmtK(video.viewCount)}</span>}
          {video.likeCount    != null && <span><Icon as={Heart} size={12} className="inline align-[-2px] mr-1" />{fmtK(video.likeCount)}</span>}
          {video.commentCount != null && <span><Icon as={MessageCircle} size={12} className="inline align-[-2px] mr-1" />{fmtK(video.commentCount)}</span>}
        </div>
        {video.title && <p className="text-[11px] text-gray-500 dark:text-gray-400 line-clamp-2 leading-tight">{video.title}</p>}
      </div>
    </a>
  )
}

function TopOfMonth({ topOfMonth }) {
  if (!topOfMonth) return null
  const { topViews, topLikes, videosThisMonth, shortsThisMonth, longsThisMonth } = topOfMonth
  const ids = new Set()
  function dedup(v) { if (!v || ids.has(v.id)) return null; ids.add(v.id); return v }
  const v1 = dedup(topViews)
  const v2 = dedup(topLikes)
  const currentMonth = new Date().toLocaleString('es-AR', { month: 'long', timeZone: 'America/Argentina/Buenos_Aires' })
  return (
    <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl p-5">
      <div className="flex items-center justify-between mb-4">
        <div>
          <p className="text-sm font-semibold text-gray-700 dark:text-gray-300">TOP del mes — {currentMonth}</p>
          <p className="text-xs text-gray-400 mt-0.5">
            {videosThisMonth > 0
              ? `${videosThisMonth} video${videosThisMonth !== 1 ? 's' : ''} este mes · ${longsThisMonth ?? 0} largo${longsThisMonth !== 1 ? 's' : ''} · ${shortsThisMonth ?? 0} short${shortsThisMonth !== 1 ? 's' : ''}`
              : 'Sin videos en lo que va del mes'}
          </p>
        </div>
      </div>
      {videosThisMonth === 0
        ? <p className="text-sm text-gray-400 text-center py-6">Aún no hay videos este mes.</p>
        : <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <TopVideoCard video={v1} rank={1} category="Más visto" />
            <TopVideoCard video={v2} rank={2} category="Más likeado" />
          </div>
      }
    </div>
  )
}

// ── Componente principal ──────────────────────────────────────────────────────

// Los datos de YouTube del proyecto tienen fecha de borrado: las políticas de YouTube
// no dejan guardar métricas de un canal que ya no está autorizado (7 días si se
// desconectó a mano, 28 si se cayó). Reconectar con la misma cuenta lo cancela.
// Ver backend/src/services/youtubeRetention.service.js.
const PURGE_WHY = {
  disconnected: 'Se desconectó el canal.',
  expired:      'Google ya no nos deja leer el canal (se revocó el acceso o venció).',
  orphan:       'Hay métricas guardadas pero ningún canal conectado.',
}
export function DataPurgeNotice({ purge }) {
  if (!purge) return null
  const date = new Date(purge.purgeAfter).toLocaleDateString('es-AR', { day: 'numeric', month: 'long' })
  return (
    <div role="alert" className="mb-4 flex items-start gap-3 rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 px-4 py-3">
      <Icon as={TriangleAlert} size={16} className="mt-0.5 flex-shrink-0 text-red-600 dark:text-red-400" />
      <div className="text-sm text-red-800 dark:text-red-200">
        <p className="font-medium">Las métricas de YouTube de este proyecto se borran el {date}.</p>
        <p className="mt-0.5 text-xs text-red-700/80 dark:text-red-300/80">
          {PURGE_WHY[purge.reason] || ''} Si conectás el mismo canal{purge.accountEmail ? ` (cuenta ${purge.accountEmail})` : ''} antes de esa fecha, no se pierde nada. Si no, se borran también de los informes ya generados.
        </p>
      </div>
    </div>
  )
}

export default function YouTubeTab({ projectId, onSelectProject, projects = [] }) {
  const currentMonth = todayAR().slice(0, 7)

  const [integration,     setIntegration]    = useState(null)
  const [metrics,         setMetrics]        = useState(null)
  const [snapshots,       setSnapshots]      = useState([])
  const [selectedMonth,   setSelectedMonth]  = useState(currentMonth)
  const [followerLogs,    setFollowerLogs]   = useState([])
  const [monthStartFollowers, setMonthStartFollowers] = useState(null)
  const [followerFilter,  setFollowerFilter] = useState('30d')
  const [followerLoading, setFollowerLoading]= useState(false)
  const [loading,         setLoading]        = useState(false)
  const [error,           setError]          = useState(null)
  const [disconnecting,   setDisconnecting]  = useState(false)
  const [deletingSnapshot, setDeletingSnapshot] = useState(false)
  const [dataPurge,       setDataPurge]      = useState(null) // { purgeAfter, reason } si los datos tienen fecha de borrado

  const fetchData = useCallback(async () => {
    if (!projectId) return
    setLoading(true); setError(null)
    api.get(`/marketing/projects/${projectId}/youtube/data-purge`)
      .then(r => setDataPurge(r.data?.purge ?? null))
      .catch(() => setDataPurge(null))
    try {
      const intgsRes = await api.get(`/marketing/projects/${projectId}/integrations`)
      const yt = intgsRes.data.find(i => i.type === 'google_youtube')
      setIntegration(yt ?? null)
      if (!yt) { setLoading(false); return }

      const today = todayAR()
      const f = FOLLOWER_FILTERS.find(x => x.key === followerFilter)
      const from = f.days ? subtractDays(today, f.days - 1) : undefined
      const logParams = { to: today }
      if (from) logParams.from = from

      const [metricsRes, snapshotsRes, logsRes] = await Promise.allSettled([
        api.get(`/marketing/projects/${projectId}/youtube`),
        api.get(`/marketing/projects/${projectId}/youtube/snapshots`),
        api.get(`/marketing/projects/${projectId}/youtube/followers`, { params: logParams }),
      ])

      if (metricsRes.status   === 'fulfilled') setMetrics(metricsRes.value.data)
      if (snapshotsRes.status === 'fulfilled') setSnapshots(snapshotsRes.value.data.snapshots ?? [])
      if (logsRes.status      === 'fulfilled') {
        const logs = logsRes.value.data.logs ?? []
        setFollowerLogs(logs)
        const monthStart = todayAR().slice(0, 7) + '-01'
        const firstInMonth = logs.find(l => l.date >= monthStart)
        setMonthStartFollowers(firstInMonth?.followersCount ?? null)
      }
      if (metricsRes.status   === 'rejected')  setError(metricsRes.reason?.response?.data?.error || 'No se pudieron cargar las métricas.')
    } catch (err) {
      setError(err.response?.data?.error || 'Error al cargar datos de YouTube.')
    } finally { setLoading(false) }
  }, [projectId]) // eslint-disable-line react-hooks/exhaustive-deps

  const fetchFollowerLogs = useCallback(async (filterKey) => {
    if (!projectId) return
    setFollowerLoading(true)
    try {
      const today = todayAR()
      const f = FOLLOWER_FILTERS.find(x => x.key === filterKey)
      const from = f.days ? subtractDays(today, f.days - 1) : undefined
      const params = { to: today }
      if (from) params.from = from
      const { data } = await api.get(`/marketing/projects/${projectId}/youtube/followers`, { params })
      setFollowerLogs(data.logs ?? [])
    } catch { /* silencioso */ }
    finally { setFollowerLoading(false) }
  }, [projectId])

  useEffect(() => { fetchData() }, [fetchData])

  async function handleDisconnect() {
    if (!(await confirmGoogleDisconnect({ projectId, type: 'google_youtube', question: '¿Desconectar el canal de YouTube de este proyecto?' }))) return
    setDisconnecting(true)
    try {
      await api.delete(`/marketing/projects/${projectId}/integrations/google_youtube`)
      setIntegration(null); setMetrics(null); setSnapshots([])
    } catch (err) {
      alert(err.response?.data?.error || 'No se pudo desconectar.')
    } finally { setDisconnecting(false) }
  }

  async function handleDeleteSnapshot() {
    if (!window.confirm(`¿Borrar el snapshot de ${monthLabel(selectedMonth)}? También se eliminarán los registros diarios de suscriptores de ese mes. No se puede deshacer.`)) return
    setDeletingSnapshot(true)
    try {
      await api.delete(`/marketing/projects/${projectId}/youtube/snapshots/${selectedMonth}`)
      setSelectedMonth(currentMonth)
      await fetchData()
    } catch (err) {
      alert(err.response?.data?.error || 'No se pudo borrar el snapshot.')
    } finally { setDeletingSnapshot(false) }
  }

  if (!projectId) return (
    <CrossProjectNetworkPanel brand={BRAND} network="youtube" audienceNoun="suscriptores" onSelectProject={onSelectProject}
      renderSecondary={p => (
        <>
          <span className="text-gray-400">{fmtK(p.followersCount)} suscriptores</span>
          {p.monthViews != null && <span className="text-gray-400"><Icon as={Eye} size={12} className="inline align-[-2px] mr-1" />{fmtK(p.monthViews)} vistas/mes</span>}
          {p.engagementRate != null && <span className={engColor(p.engagementRate)}>{p.engagementRate.toFixed(2)}% eng.</span>}
          {p.videosThisMonth != null && <span className="text-gray-400">{p.videosThisMonth} videos</span>}
        </>
      )}
    />
  )

  if (loading) return <FunLoader messages={YOUTUBE_LOADING_MESSAGES} />

  if (!integration) return (
    <>
      <DataPurgeNotice purge={dataPurge} />
      <ConnectPrompt projectId={projectId} onConnected={fetchData} />
    </>
  )
  if (integration.status === 'expired') return (
    <>
      <DataPurgeNotice purge={dataPurge} />
      <ExpiredNotice brand={BRAND}>
        <OAuthMethod brand={BRAND} getAuthUrl={authUrl(projectId)} onConnected={fetchData} cta="Reconectar con Google" />
      </ExpiredNotice>
    </>
  )

  const availableMonths = [...new Set([currentMonth, ...snapshots.map(s => s.month)])].sort().reverse()
  const isCurrentMonth  = selectedMonth === currentMonth
  const displayData     = isCurrentMonth ? metrics : (snapshots.find(s => s.month === selectedMonth) ?? null)
  const canDeleteSnapshot = snapshots.some(s => s.month === selectedMonth)

  const monthlyGain = (isCurrentMonth && displayData?.subscriberCount != null && monthStartFollowers != null)
    ? displayData.subscriberCount - monthStartFollowers
    : null

  return (
    <div className="space-y-4">

      <AccountHeader brand={BRAND} integration={integration}
        avatarUrl={metrics?.avatarUrl} name={metrics?.title}
        profileUrl={metrics?.customUrl
          ? `https://www.youtube.com/${metrics.customUrl}`
          : metrics?.channelId && `https://www.youtube.com/channel/${metrics.channelId}`}
        subtitle={metrics && `${fmtK(metrics.viewCountTotal)} vistas totales · ${fmtNum(metrics.videoCount)} videos`}
        onDisconnect={handleDisconnect} disconnecting={disconnecting}>
        <AccountBio>{metrics?.description}</AccountBio>
      </AccountHeader>

      {error && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-xl p-4 text-sm text-red-700 dark:text-red-300">{error}</div>
      )}

      {availableMonths.length > 0 && (
        <MonthNav selectedMonth={selectedMonth} availableMonths={availableMonths} onChange={setSelectedMonth}
          canDelete={canDeleteSnapshot} onDelete={handleDeleteSnapshot} deleting={deletingSnapshot} />
      )}

      {displayData && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <AudienceCard label="Suscriptores" count={displayData.subscriberCount} monthlyGain={monthlyGain}
            sub={displayData.videoCount != null ? `${fmtNum(displayData.videoCount)} videos en total` : null} />
          <KpiCard label="Vistas del mes"
            value={displayData.monthViews != null ? fmtK(displayData.monthViews) : '—'}
            sub="videos publicados este mes"
          />
          <KpiCard label="Videos del mes"
            value={displayData.videosThisMonth != null ? fmtNum(displayData.videosThisMonth) : '—'}
            sub={(displayData.longsThisMonth != null || displayData.shortsThisMonth != null)
              ? `${displayData.longsThisMonth ?? 0} largos · ${displayData.shortsThisMonth ?? 0} shorts`
              : (isCurrentMonth ? 'este mes' : 'ese mes')}
          />
          <KpiCard label="Avg. Views"
            value={displayData.avgViews != null ? fmtK(displayData.avgViews) : '—'}
            sub="promedio por video"
          />
          <KpiCard label="Engagement"
            value={displayData.engagementRate != null ? `${displayData.engagementRate}%` : '—'}
            valueClass={engColor(displayData.engagementRate)}
            sub={engLabel(displayData.engagementRate)}
          />
        </div>
      )}

      {/* Análisis con IA: diagnóstico vs. mes anterior, objetivos y brief orgánico */}
      <RrssAdvisorPanel
        projectId={projectId}
        projectName={projects.find(p => String(p.id) === String(projectId))?.name}
        platform="youtube"
      />

      {isCurrentMonth && metrics?.topOfMonth && <TopOfMonth topOfMonth={metrics.topOfMonth} />}

      {/* Evolución de suscriptores */}
      {integration && (() => {
        const snapshotFallback = followerLogs.length < 2 && snapshots.filter(s => s.subscriberCount != null).length >= 2
          ? snapshots.filter(s => s.subscriberCount != null).map(s => ({ date: `${s.month}-01`, followersCount: s.subscriberCount }))
          : null
        const chartData = snapshotFallback || followerLogs
        const hasChart  = chartData.length >= 2

        return (
          <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl p-5">
            <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
              <div>
                <p className="text-sm font-semibold text-gray-700 dark:text-gray-300">Evolución de suscriptores</p>
                {snapshotFallback && (
                  <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">Datos mensuales · el gráfico diario se irá completando</p>
                )}
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {hasChart && (() => {
                  const delta = chartData[chartData.length - 1].followersCount - chartData[0].followersCount
                  return (
                    <span className={`text-xs font-semibold ${delta >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-500'}`}>
                      {delta >= 0 ? '+' : ''}{fmtNum(delta)} en el período
                    </span>
                  )
                })()}
                {!snapshotFallback && (
                  <div className="flex gap-1 flex-wrap">
                    {FOLLOWER_FILTERS.map(f => (
                      <button key={f.key} onClick={() => { setFollowerFilter(f.key); fetchFollowerLogs(f.key) }}
                        className={`px-2.5 py-1 text-xs rounded-lg transition-colors ${followerFilter === f.key ? 'text-white' : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'}`}
                        style={followerFilter === f.key ? { backgroundColor: RED } : {}}
                      >{f.label}</button>
                    ))}
                  </div>
                )}
              </div>
            </div>
            {followerLoading
              ? <div className="flex justify-center py-10"><LoadingSpinner size="sm" /></div>
              : hasChart
                ? <LineChart data={chartData} valueAccessor={d => d.followersCount} labelAccessor={d => snapshotFallback ? d.date?.slice(0, 7) : d.date?.slice(5)} color={RED} formatY={v => fmtK(Math.round(v))} chartHeight={160} displayHeight={180} bare />
                : <p className="text-sm text-gray-400 dark:text-gray-500 text-center py-8">Recopilando información, pronto vas a poder ver la evolución de suscriptores.</p>
            }
          </div>
        )
      })()}

      {/* Engagement histórico mensual */}
      {snapshots.filter(d => d.engagementRate != null).length >= 2 && (
        <LineChart
          data={snapshots.filter(d => d.engagementRate != null)}
          valueAccessor={d => d.engagementRate}
          labelAccessor={d => d.month?.slice(5)}
          color={RED}
          formatY={v => `${v.toFixed(1)}%`}
          chartHeight={160} displayHeight={180}
        />
      )}
    </div>
  )
}
