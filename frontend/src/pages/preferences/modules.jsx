import { useState, useEffect } from 'react'
import api from '../../api/client'
import { useAuth } from '../../context/AuthContext'
import { useWorkspace } from '../../context/WorkspaceContext'
import { moduleMeta } from '../../lib/moduleCatalog'
import ModuleAccessEditor from '../../components/ModuleAccessEditor'
import { invalidateFeatureFlag, useFeatureFlag } from '../../hooks/useFeatureFlag'
import { NAV, SECTION_DESCRIPTIONS, HIDDEN_SECTIONS } from '../../components/marketing/marketingNav'
import { Toggle } from './shared'

// Toda la configuración de un módulo opcional en un solo lugar: encendido/apagado,
// acceso por rol, y lo específico de cada módulo (hoy solo Marketing tiene algo
// propio: qué pestañas se ven + sus automatizaciones/avisos por email). Antes esto
// vivía repartido en 3 sitios distintos (⚙️ dentro de Marketing, bloque "Marketing"
// y bloque "Módulos adicionales" en Preferencias → Globales), lo que confundía cuál
// "on/off" era cuál.
export default function ModulesTab({ loaded }) {
  const { user } = useAuth()
  const { refreshWorkspace } = useWorkspace()

  const [wsFeatures,         setWsFeatures]         = useState(null)
  const [togglingFeature,    setTogglingFeature]    = useState(null)
  const [moduleAccess,       setModuleAccess]       = useState(null)
  const [savingModuleAccess, setSavingModuleAccess] = useState(null)

  // EOS: proyecto asociado para tareas y reuniones
  const [projects,            setProjects]            = useState([])
  const [eosMeetingProjectId, setEosMeetingProjectId] = useState('')
  const [savingEosProject,    setSavingEosProject]    = useState(false)

  // Finanzas: proyecto asociado a las tareas que se mandan al dashboard desde Pendientes
  const [financeTaskProjectId, setFinanceTaskProjectId] = useState('')
  const [savingFinanceProject, setSavingFinanceProject] = useState(false)
  // Finanzas: cómo se interpreta el "Monto" al facturar con un emisor responsable_inscripto
  const [financeIvaMode, setFinanceIvaMode] = useState('add')
  const [savingIvaMode, setSavingIvaMode] = useState(false)

  // Marketing: configuración propia del módulo
  const [globalSettings,      setGlobalSettings]      = useState(null)
  const [sectionsErr,         setSectionsErr]         = useState('')
  // Mailing tiene flag propio: si el workspace no lo tiene, no se ofrece acá. Las
  // secciones con `hidden` están apagadas en el código para todos los workspaces
  // (ver marketingNav.js): ofrecer el checkbox sería una opción que no hace nada.
  const { enabled: mailingFlag } = useFeatureFlag('mailing')
  const navShown = NAV.filter(n => !n.hidden && (n.id !== 'mailing' || mailingFlag))
  const [marketingDigestTest, setMarketingDigestTest] = useState({ sending: false, msg: '', error: false })

  useEffect(() => {
    if (!user?.isAdmin) return
    api.get('/workspaces/current/features').then(({ data }) => setWsFeatures(data)).catch(() => setWsFeatures([]))
    api.get('/workspaces/current/module-access').then(({ data }) => setModuleAccess(data)).catch(() => setModuleAccess({}))
    api.get('/projects/settings').then(({ data }) => setGlobalSettings(data)).catch(() => {})
  }, [user?.isAdmin])

  // EOS habilitado → cargar proyectos + el proyecto asociado a tareas/reuniones
  const eosEnabled = !!wsFeatures?.some(f => f.key === 'eos' && !f.disabled)
  // Finanzas habilitado → cargar proyectos + el proyecto asociado a las tareas de Pendientes
  const financeEnabled = !!wsFeatures?.some(f => f.key === 'finanzas' && !f.disabled)
  useEffect(() => {
    if (!user?.isAdmin || (!eosEnabled && !financeEnabled)) return
    api.get('/projects').then(({ data }) => setProjects(data || [])).catch(() => {})
  }, [user?.isAdmin, eosEnabled, financeEnabled])

  useEffect(() => {
    if (!user?.isAdmin || !eosEnabled) return
    api.get('/eos').then(({ data }) => setEosMeetingProjectId(data?.meetingProjectId ?? '')).catch(() => {})
  }, [user?.isAdmin, eosEnabled])

  useEffect(() => {
    if (!user?.isAdmin || !financeEnabled) return
    api.get('/workspaces/current').then(({ data }) => {
      setFinanceTaskProjectId(data?.financeTaskProjectId ?? '')
      setFinanceIvaMode(data?.financeIvaMode || 'add')
    }).catch(() => {})
  }, [user?.isAdmin, financeEnabled])

  async function handleSaveEosProject(value) {
    const pid = value ? Number(value) : null
    const prev = eosMeetingProjectId
    setEosMeetingProjectId(value ? Number(value) : '')
    setSavingEosProject(true)
    try {
      await api.patch('/eos', { meetingProjectId: pid })
    } catch {
      setEosMeetingProjectId(prev)
    } finally {
      setSavingEosProject(false)
    }
  }

  async function handleSaveFinanceProject(value) {
    const pid = value ? Number(value) : null
    const prev = financeTaskProjectId
    setFinanceTaskProjectId(value ? Number(value) : '')
    setSavingFinanceProject(true)
    try {
      await api.patch('/workspaces/current', { financeTaskProjectId: pid })
    } catch {
      setFinanceTaskProjectId(prev)
    } finally {
      setSavingFinanceProject(false)
    }
  }

  async function handleSaveIvaMode(value) {
    const prev = financeIvaMode
    setFinanceIvaMode(value)
    setSavingIvaMode(true)
    try {
      await api.patch('/workspaces/current', { financeIvaMode: value })
    } catch {
      setFinanceIvaMode(prev)
    } finally {
      setSavingIvaMode(false)
    }
  }

  async function handleToggleFeature(key, currentlyDisabled) {
    const next = !currentlyDisabled
    setTogglingFeature(key)
    try {
      await api.patch(`/workspaces/current/features/${key}`, { disabled: next })
      setWsFeatures(prev => prev.map(f => f.key === key ? { ...f, disabled: next } : f))
      invalidateFeatureFlag(key)
    } catch (err) { alert(err.response?.data?.error || 'No se pudo cambiar el módulo') }
    finally { setTogglingFeature(null) }
  }

  async function handleChangeModuleAccess(key, nextConfig) {
    const prev = moduleAccess?.[key]
    setModuleAccess(m => ({ ...m, [key]: nextConfig }))
    setSavingModuleAccess(key)
    try {
      await api.patch(`/workspaces/current/module-access/${key}`, nextConfig)
    } catch (_) {
      setModuleAccess(m => ({ ...m, [key]: prev }))
    } finally {
      setSavingModuleAccess(null)
    }
  }

  async function handleGlobalSetting(patch) {
    setGlobalSettings(prev => ({ ...prev, ...patch }))
    try {
      await api.patch('/projects/settings', patch)
      if ('marketingDisabledSections' in patch) refreshWorkspace()
    } catch (_) {
      api.get('/projects/settings').then(({ data }) => setGlobalSettings(data))
    }
  }

  async function handleToggleNavSection(id) {
    setSectionsErr('')
    const current = globalSettings?.marketingDisabledSections || []
    const next = current.includes(id) ? current.filter(x => x !== id) : [...current, id]
    if (navShown.every(n => next.includes(n.id))) {
      setSectionsErr('Debe quedar al menos una pestaña visible.')
      return
    }
    handleGlobalSetting({ marketingDisabledSections: next })
  }

  async function handleSendMarketingDigestNow() {
    setMarketingDigestTest({ sending: true, msg: '', error: false })
    try {
      const { data } = await api.post('/projects/settings/marketing-digest/test')
      const detail = data.count > 0
        ? `${data.count} proyecto${data.count === 1 ? '' : 's'} con pendientes`
        : 'todo al día, sin pendientes'
      setMarketingDigestTest({ sending: false, msg: `Enviado a ${data.to} · ${detail}`, error: false })
    } catch (err) {
      setMarketingDigestTest({ sending: false, msg: err.response?.data?.error || 'No se pudo enviar el aviso de prueba.', error: true })
    }
    setTimeout(() => setMarketingDigestTest(s => ({ ...s, msg: '' })), 6000)
  }

  if (!moduleAccess || !wsFeatures) {
    return (
      <div className="bg-white dark:bg-gray-800 rounded-2xl border dark:border-gray-700 p-6">
        <p className="text-sm text-gray-400 dark:text-gray-500">Cargando…</p>
      </div>
    )
  }

  const disabledSections = globalSettings?.marketingDisabledSections || []

  return (
    <div className="bg-white dark:bg-gray-800 rounded-2xl border dark:border-gray-700 p-6">
      <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-1">Módulos</h2>
      <p className="text-xs text-gray-400 dark:text-gray-500 mb-5">
        Funcionalidades opcionales de tu workspace: encendido/apagado, quién las ve, y su configuración propia — todo junto por módulo.
      </p>

      <div className="space-y-0">
        {wsFeatures.map((feat, idx) => {
          const meta = moduleMeta(feat.key, feat.description)
          const isLast = idx === wsFeatures.length - 1
          return (
            <div key={feat.key} className={`py-4 ${isLast ? '' : 'border-b dark:border-gray-700'}`}>
              <div className="flex items-start gap-4">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-gray-800 dark:text-gray-200">{feat.name}</p>
                  <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed mt-0.5">{meta.detail}</p>
                  {feat.disabled && (
                    <span className="inline-block mt-1.5 text-xs bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400 rounded-full px-2 py-0.5">
                      Desactivado en este workspace
                    </span>
                  )}
                </div>
                <Toggle
                  on={!feat.disabled}
                  onToggle={() => handleToggleFeature(feat.key, feat.disabled)}
                  disabled={togglingFeature === feat.key || !loaded}
                />
              </div>

              {/* EOS y Gamification quedan estrictamente admin-only, sin acceso configurable por
                  rol — moduleAccess[feat.key] no viene para esas claves (ver lib/moduleAccess.js). */}
              {!feat.disabled && moduleAccess[feat.key] && (
                <ModuleAccessEditor
                  config={moduleAccess[feat.key]}
                  onChange={next => handleChangeModuleAccess(feat.key, next)}
                  disabled={savingModuleAccess === feat.key}
                />
              )}

              {/* Marketing/Contenido se apagan además POR PROYECTO (ver concepto
                  "Secciones por proyecto (Marketing, Contenido, Briefs)"): el toggle de acá es del
                  workspace entero, así que se avisa dónde está el otro. */}
              {!feat.disabled && (feat.key === 'marketing' || feat.key === 'contenido') && (
                <p className="mt-2 ml-12 text-[11px] text-gray-500 dark:text-gray-400 leading-snug">
                  No todas las cuentas usan {feat.name}: también se prende o apaga por proyecto, desde su ficha → Ajustes.
                </p>
              )}

              {/* EOS habilitado → proyecto asociado a tareas y reuniones */}
              {feat.key === 'eos' && !feat.disabled && (
                <div className="mt-3 ml-12 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-700/30 p-3">
                  <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Proyecto para tareas y reuniones de EOS
                  </label>
                  <p className="text-[11px] text-gray-500 dark:text-gray-400 mb-2 leading-snug">
                    El tiempo de las reuniones L10 y las tareas enviadas al dashboard se registran en este proyecto.
                    Las reuniones también traen automáticamente a su equipo.
                  </p>
                  <select
                    value={eosMeetingProjectId || ''}
                    onChange={e => handleSaveEosProject(e.target.value)}
                    disabled={savingEosProject}
                    className="w-full sm:w-80 text-sm border border-gray-200 dark:border-gray-600 rounded-lg px-3 py-1.5 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-primary-400 disabled:opacity-60"
                  >
                    <option value="">— Elegir proyecto —</option>
                    {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                  {!eosMeetingProjectId && (
                    <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1.5">
                      Asociá un proyecto para poder iniciar reuniones y enviar To-Dos al dashboard.
                    </p>
                  )}
                </div>
              )}

              {/* Finanzas habilitado → proyecto asociado a las tareas de Pendientes */}
              {feat.key === 'finanzas' && !feat.disabled && (
                <div className="mt-3 ml-12 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-700/30 p-3">
                  <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Proyecto para tareas de Finanzas
                  </label>
                  <p className="text-[11px] text-gray-500 dark:text-gray-400 mb-2 leading-snug">
                    Al asignarle un responsable a una tarea en Finanzas → Pendientes, se crea en el dashboard de esa persona dentro de este proyecto.
                  </p>
                  <select
                    value={financeTaskProjectId || ''}
                    onChange={e => handleSaveFinanceProject(e.target.value)}
                    disabled={savingFinanceProject}
                    className="w-full sm:w-80 text-sm border border-gray-200 dark:border-gray-600 rounded-lg px-3 py-1.5 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-primary-400 disabled:opacity-60"
                  >
                    <option value="">— Elegir proyecto —</option>
                    {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                  {!financeTaskProjectId && (
                    <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1.5">
                      Asociá un proyecto para poder asignar responsables a las tareas de Pendientes.
                    </p>
                  )}
                  <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mt-3 mb-1">
                    IVA al facturar electrónicamente
                  </label>
                  <p className="text-[11px] text-gray-500 dark:text-gray-400 mb-2 leading-snug">
                    Cómo se interpreta el "Monto" tipeado en Nueva factura/Nota de débito para un emisor Responsable Inscripto.
                  </p>
                  <select
                    value={financeIvaMode}
                    onChange={e => handleSaveIvaMode(e.target.value)}
                    disabled={savingIvaMode}
                    className="w-full sm:w-80 text-sm border border-gray-200 dark:border-gray-600 rounded-lg px-3 py-1.5 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-primary-400 disabled:opacity-60"
                  >
                    <option value="add">Se suma arriba (el monto es neto, sin IVA)</option>
                    <option value="included">Ya incluido (el monto es el total con IVA)</option>
                  </select>
                </div>
              )}

              {/* RRHH habilitado → acumulación automática de vacaciones */}
              {feat.key === 'rrhh' && !feat.disabled && globalSettings && (
                <div className="mt-3 ml-12 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-700/30 p-3">
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex-1">
                      <p className="text-xs font-medium text-gray-800 dark:text-gray-200">Acumulación automática de vacaciones</p>
                      <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
                        Suma días de vacaciones automáticamente en el aniversario de ingreso de cada persona. No es retroactiva: solo cuenta desde que se activa.
                      </p>
                    </div>
                    <Toggle
                      on={!!globalSettings.vacationAccrualEnabled}
                      onToggle={() => handleGlobalSetting({ vacationAccrualEnabled: !globalSettings.vacationAccrualEnabled })}
                      disabled={!loaded}
                    />
                  </div>
                  {globalSettings.vacationAccrualEnabled && (
                    <div className="mt-3 flex items-center gap-2 flex-wrap text-xs text-gray-700 dark:text-gray-300">
                      <span>Se agregan</span>
                      <input
                        type="number" min="0.5" max="60" step="0.5"
                        value={globalSettings.vacationAccrualDays ?? 1}
                        onChange={e => setGlobalSettings(p => ({ ...p, vacationAccrualDays: e.target.value }))}
                        onBlur={e => handleGlobalSetting({ vacationAccrualDays: Math.max(0.5, Math.min(60, Number(e.target.value) || 1)) })}
                        className="w-16 text-center border border-gray-200 dark:border-gray-600 rounded-lg px-2 py-1 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-primary-400"
                      />
                      <span>día(s) cada</span>
                      <select
                        value={globalSettings.vacationAccrualIntervalMonths ?? 1}
                        onChange={e => handleGlobalSetting({ vacationAccrualIntervalMonths: Number(e.target.value) })}
                        className="border border-gray-200 dark:border-gray-600 rounded-lg px-2 py-1 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-primary-400"
                      >
                        <option value={1}>mes</option>
                        <option value={3}>trimestre</option>
                        <option value={6}>semestre</option>
                        <option value={12}>año</option>
                      </select>
                    </div>
                  )}
                </div>
              )}

              {/* RRHH habilitado → cómo se cuentan los días de vacaciones */}
              {feat.key === 'rrhh' && !feat.disabled && globalSettings && (
                <div className="mt-3 ml-12 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-700/30 p-3">
                  <p className="text-xs font-medium text-gray-800 dark:text-gray-200">Cómo se cuentan las vacaciones</p>
                  <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
                    Lo que se descuenta del saldo al aprobar un pedido de vacaciones. Con días corridos, una semana (lunes a domingo) descuenta 7 días; con días hábiles, 5. Cambiarlo no toca los pedidos ya aprobados.
                  </p>
                  <div className="mt-3 flex items-center gap-2 flex-wrap text-xs text-gray-700 dark:text-gray-300">
                    <span>Contar</span>
                    <select
                      value={globalSettings.vacationCalendarDays ? 'calendar' : 'business'}
                      onChange={async e => {
                        await handleGlobalSetting({ vacationCalendarDays: e.target.value === 'calendar' })
                        refreshWorkspace()
                      }}
                      disabled={!loaded}
                      className="border border-gray-200 dark:border-gray-600 rounded-lg px-2 py-1 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-primary-400"
                    >
                      <option value="business">días hábiles (lunes a viernes)</option>
                      <option value="calendar">días corridos</option>
                    </select>
                  </div>
                </div>
              )}

              {/* RRHH habilitado → vencimiento de las faltas (Desempeño) */}
              {feat.key === 'rrhh' && !feat.disabled && globalSettings && (
                <div className="mt-3 ml-12 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-700/30 p-3">
                  <p className="text-xs font-medium text-gray-800 dark:text-gray-200">Vencimiento de las faltas</p>
                  <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
                    Una falta registrada en Desempeño deja de contar pasado este tiempo. Cambiarlo no afecta a las ya registradas: cada una guarda su propio vencimiento.
                  </p>
                  <div className="mt-3 flex items-center gap-2 flex-wrap text-xs text-gray-700 dark:text-gray-300">
                    <span>Una falta deja de contar a los</span>
                    <select
                      value={globalSettings.strikeExpiryMonths ?? 12}
                      onChange={e => handleGlobalSetting({ strikeExpiryMonths: Number(e.target.value) })}
                      className="border border-gray-200 dark:border-gray-600 rounded-lg px-2 py-1 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-primary-400"
                    >
                      <option value={6}>6 meses</option>
                      <option value={12}>12 meses</option>
                      <option value={18}>18 meses</option>
                      <option value={24}>24 meses</option>
                      <option value={0}>nunca (solo se levantan a mano)</option>
                    </select>
                  </div>
                </div>
              )}

              {/* Marketing habilitado → pestañas visibles + automatizaciones/avisos */}
              {feat.key === 'marketing' && !feat.disabled && globalSettings && (
                <div className="mt-3 ml-12 space-y-4">

                  <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-700/30 p-3">
                    <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">
                      Pestañas visibles
                    </label>
                    <p className="text-[11px] text-gray-500 dark:text-gray-400 mb-2 leading-snug">
                      Elegí qué pestañas ve el equipo dentro de Marketing. Útil para ocultar las que no aplican a este workspace.
                    </p>
                    <div className="space-y-0.5">
                      {navShown.map(n => (
                        <label key={n.id} className="flex items-start gap-2.5 py-1.5 px-1 rounded-lg hover:bg-white dark:hover:bg-gray-700/60 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={!disabledSections.includes(n.id)}
                            onChange={() => handleToggleNavSection(n.id)}
                            className="mt-0.5 rounded border-gray-300 text-primary-600 focus:ring-primary-500 flex-shrink-0"
                          />
                          <span className="min-w-0">
                            <span className="block text-xs font-medium text-gray-800 dark:text-gray-200">{n.label}</span>
                            <span className="block text-[11px] text-gray-400 dark:text-gray-500">{SECTION_DESCRIPTIONS[n.id]}</span>
                          </span>
                        </label>
                      ))}
                    </div>
                    {sectionsErr && <p className="text-[11px] text-red-600 dark:text-red-400 mt-1.5">{sectionsErr}</p>}
                  </div>

                  <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-700/30 p-3">
                    <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-2">
                      Automatizaciones y avisos
                    </label>

                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-4 pb-3 border-b border-gray-200/70 dark:border-gray-700">
                        <div className="flex-1">
                          <p className="text-xs font-medium text-gray-800 dark:text-gray-200">Análisis automático de Ads (IA)</p>
                          <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">Cada lunes analiza con IA las cuentas de Meta Ads / Google Ads conectadas de todos los proyectos y deja el diagnóstico en la pestaña de cada cuenta. Solo corre en proyectos con una cuenta de ads conectada.</p>
                        </div>
                        <Toggle on={globalSettings.adsAdvisorAutoEnabled !== false} onToggle={() => handleGlobalSetting({ adsAdvisorAutoEnabled: !(globalSettings.adsAdvisorAutoEnabled !== false) })} disabled={!loaded} />
                      </div>

                      <div className="flex items-start justify-between gap-4 pb-3 border-b border-gray-200/70 dark:border-gray-700">
                        <div className="flex-1">
                          <p className="text-xs font-medium text-gray-800 dark:text-gray-200">Análisis automático de RRSS (IA)</p>
                          <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">Cada lunes analiza con IA las redes sociales conectadas de todos los proyectos (tendencia, competencia, objetivos y brief) y deja el diagnóstico en la pestaña de cada red. Solo corre en proyectos con alguna red social conectada.</p>
                        </div>
                        <Toggle on={globalSettings.rrssAdvisorAutoEnabled !== false} onToggle={() => handleGlobalSetting({ rrssAdvisorAutoEnabled: !(globalSettings.rrssAdvisorAutoEnabled !== false) })} disabled={!loaded} />
                      </div>

                      {/* El aviso es el contenido de "Prioridades" por mail: con la pestaña
                          oculta (`hidden` en marketingNav.js) el backend tampoco lo manda
                          (MARKETING_HIDDEN_SECTIONS), así que no se ofrece el toggle. */}
                      {!HIDDEN_SECTIONS.includes('hoy') && (
                        <div className="pb-3 border-b border-gray-200/70 dark:border-gray-700">
                          <div className="flex items-start justify-between gap-4">
                            <div className="flex-1">
                              <p className="text-xs font-medium text-gray-800 dark:text-gray-200">Aviso semanal de Prioridades por email</p>
                              <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">Todos los lunes, si hay proyectos con recomendaciones de alta prioridad pendientes (SEO/GEO, objetivos, RRSS, Ads, informes), se manda un resumen a los admins/owners.</p>
                            </div>
                            <Toggle on={globalSettings.marketingDigestEnabled !== false} onToggle={() => handleGlobalSetting({ marketingDigestEnabled: !(globalSettings.marketingDigestEnabled !== false) })} disabled={!loaded} />
                          </div>
                          {globalSettings.marketingDigestEnabled !== false && (
                            <div className="mt-3 flex items-center gap-3 flex-wrap">
                              <button
                                onClick={handleSendMarketingDigestNow}
                                disabled={marketingDigestTest.sending}
                                className="text-xs font-medium px-3 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-white dark:hover:bg-gray-700 disabled:opacity-50 transition-colors"
                              >
                                {marketingDigestTest.sending ? 'Enviando…' : 'Enviar ahora a mi correo'}
                              </button>
                              {marketingDigestTest.msg && (
                                <span className={`text-xs ${marketingDigestTest.error ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400'}`}>{marketingDigestTest.msg}</span>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      <div className="flex items-start justify-between gap-4">
                        <div className="flex-1">
                          <p className="text-xs font-medium text-gray-800 dark:text-gray-200">Alertas SEO automáticas</p>
                          <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">Compara Search Console del mes cerrado vs. el anterior y avisa por email a los admins si hay caídas relevantes (clicks, posición, Domain Rating, keywords fuera del top 10). Corre el 1° de cada mes.</p>
                        </div>
                        <Toggle on={globalSettings.seoAlertsEnabled !== false} onToggle={() => handleGlobalSetting({ seoAlertsEnabled: !(globalSettings.seoAlertsEnabled !== false) })} disabled={!loaded} />
                      </div>
                    </div>
                  </div>

                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
