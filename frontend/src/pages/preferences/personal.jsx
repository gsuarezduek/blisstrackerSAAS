import { useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../../api/client'
import { useAuth } from '../../context/AuthContext'
import { Toggle } from './shared'

export default function PersonalTab({ loaded, weeklyEmail, dailyInsight, notesBoard, setWeeklyEmail, setDailyInsight, setNotesBoard }) {
  const { user, updateUser } = useAuth()
  const [togglingW, setTogglingW] = useState(false)
  const [togglingD, setTogglingD] = useState(false)
  const [togglingN, setTogglingN] = useState(false)
  const [sending,   setSending]   = useState(false)
  const [sendMsg,   setSendMsg]   = useState({ text: '', error: false })
  const [fbType,    setFbType]    = useState('SUGGESTION')
  const [fbMessage, setFbMessage] = useState('')
  const [fbSending, setFbSending] = useState(false)
  const [fbMsg,     setFbMsg]     = useState({ text: '', error: false })

  async function handleToggleWeekly() {
    const next = !weeklyEmail
    setTogglingW(true)
    try {
      await api.patch('/profile/preferences', { weeklyEmailEnabled: next })
      setWeeklyEmail(next)
    } catch (err) { alert(err.response?.data?.error || 'No se pudo guardar la preferencia') }
    finally { setTogglingW(false) }
  }

  async function handleToggleNotesBoard() {
    const next = !notesBoard
    setTogglingN(true)
    try {
      await api.patch('/profile/preferences', { notesBoardEnabled: next })
      setNotesBoard(next)
      updateUser({ notesBoardEnabled: next })   // para que la pizarra aparezca/desaparezca al instante
    } catch (err) { alert(err.response?.data?.error || 'No se pudo guardar la preferencia') }
    finally { setTogglingN(false) }
  }

  async function handleToggleInsight() {
    const next = !dailyInsight
    setTogglingD(true)
    try {
      // Al apagar el insight se apagan también los sub-features
      await api.patch('/profile/preferences', {
        dailyInsightEnabled:  next,
        insightMemoryEnabled: next,
        taskQualityEnabled:   next,
      })
      setDailyInsight(next)
      updateUser({ dailyInsightEnabled: next })
    } catch (err) { alert(err.response?.data?.error || 'No se pudo guardar la preferencia') }
    finally { setTogglingD(false) }
  }

  async function handleSendNow() {
    setSending(true)
    setSendMsg({ text: '', error: false })
    try {
      await api.post('/profile/weekly-email/send')
      setSendMsg({ text: '¡Email enviado! Revisá tu bandeja de entrada.', error: false })
    } catch (err) {
      setSendMsg({ text: err.response?.data?.error || 'Error al enviar el email.', error: true })
    } finally {
      setSending(false)
    }
  }

  // Enviar feedback vivía en un botón al pie del selector de canales del Chat: elegir un
  // canal y reportar un error no tienen nada que ver, y en la página a tres columnas
  // quedaba colgado al pie. Acá es un formulario inline y no el modal de antes porque la
  // página ya es una lista de secciones (y ese modal estaba anclado abajo a la derecha,
  // donde vivía el botón flotante que dejó de existir).
  async function handleSendFeedback(e) {
    e.preventDefault()
    if (!fbMessage.trim()) return
    setFbSending(true)
    setFbMsg({ text: '', error: false })
    try {
      await api.post('/feedback', { type: fbType, message: fbMessage })
      setFbMessage('')
      setFbType('SUGGESTION')
      setFbMsg({ text: '¡Gracias! Tu mensaje ya está en camino al equipo de BlissTracker.', error: false })
    } catch (err) {
      setFbMsg({ text: err.response?.data?.error || 'No se pudo enviar el mensaje.', error: true })
    } finally {
      setFbSending(false)
    }
  }

  return (
    <>
      {/* Insight diario con IA */}
      <div className="bg-white dark:bg-gray-800 rounded-2xl border dark:border-gray-700 p-6">
        <div className="flex items-start justify-between gap-4 mb-5">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <h2 className="text-base font-semibold text-gray-900 dark:text-white">Insight diario con IA</h2>
              <span className="text-xs bg-primary-100 dark:bg-primary-900/40 text-primary-600 dark:text-primary-400 rounded-full px-2 py-0.5 font-medium">IA</span>
            </div>
            <p className="text-xs text-gray-400 dark:text-gray-500">
              Un coach de productividad personal basado en GTD que analiza tus tareas cada día y genera recomendaciones concretas y accionables.
            </p>
          </div>
          <Toggle on={dailyInsight} onToggle={handleToggleInsight} disabled={togglingD || !loaded} />
        </div>
        <div className={`space-y-0 border-t dark:border-gray-700 transition-opacity duration-200 ${dailyInsight ? 'opacity-100' : 'opacity-40 pointer-events-none'}`}>
          <div className="flex items-start gap-3 py-4 border-b dark:border-gray-700">
            <div className="mt-0.5 flex-shrink-0 text-green-500">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                <path fillRule="evenodd" d="M16.704 4.153a.75.75 0 01.143 1.052l-8 10.5a.75.75 0 01-1.127.075l-4.5-4.5a.75.75 0 011.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 011.05-.143z" clipRule="evenodd" />
              </svg>
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-gray-800 dark:text-gray-200">Memoria de aprendizaje</p>
              <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed mt-0.5">
                El sistema aprende de tus patrones semana a semana: cuándo tendés a bloquearte, en qué proyectos rendís mejor y qué días son más productivos. El insight evoluciona con vos.
              </p>
            </div>
          </div>
          <div className="flex items-start gap-3 py-4 border-b dark:border-gray-700">
            <div className="mt-0.5 flex-shrink-0 text-green-500">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                <path fillRule="evenodd" d="M16.704 4.153a.75.75 0 01.143 1.052l-8 10.5a.75.75 0 01-1.127.075l-4.5-4.5a.75.75 0 011.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 011.05-.143z" clipRule="evenodd" />
              </svg>
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-gray-800 dark:text-gray-200">Coaching de calidad de tareas</p>
              <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed mt-0.5">
                La IA detecta tareas con descripciones vagas y sugiere reformularlas como acciones concretas según GTD. "Trabajar en web" se convierte en "Enviar 3 opciones de homepage para aprobación".
              </p>
            </div>
          </div>
          {user?.isAdmin && (
            <div className="flex items-start gap-3 py-4">
              <div className="mt-0.5 flex-shrink-0 text-green-500">
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                  <path fillRule="evenodd" d="M16.704 4.153a.75.75 0 01.143 1.052l-8 10.5a.75.75 0 01-1.127.075l-4.5-4.5a.75.75 0 011.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 011.05-.143z" clipRule="evenodd" />
                </svg>
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-gray-800 dark:text-gray-200">Conocimiento de roles</p>
                <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed mt-0.5">
                  El insight detecta tareas recurrentes esperadas según el rol que no fueron registradas.
                </p>
              </div>
              <Link to="/admin?tab=roles"
                className="flex-shrink-0 text-xs px-3 py-1.5 rounded-lg font-medium bg-primary-50 dark:bg-primary-900/30 text-primary-600 dark:text-primary-400 hover:bg-primary-100 dark:hover:bg-primary-900/50 border border-primary-200 dark:border-primary-800 transition-colors whitespace-nowrap">
                Configurar →
              </Link>
            </div>
          )}
        </div>
      </div>

      {/* Notificaciones y comunicación */}
      <div className="bg-white dark:bg-gray-800 rounded-2xl border dark:border-gray-700 p-6">
        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-1">Notificaciones y comunicación</h2>
        <p className="text-xs text-gray-400 dark:text-gray-500 mb-5">Elegí qué comunicaciones querés recibir por email.</p>
        <div className="flex items-start justify-between gap-4 py-4 border-b dark:border-gray-700">
          <div className="flex-1">
            <div className="flex items-center gap-2 mb-1">
              <span className="text-sm font-medium text-gray-800 dark:text-gray-200">Resumen semanal de productividad</span>
              <span className="text-xs bg-primary-100 dark:bg-primary-900/40 text-primary-600 dark:text-primary-400 rounded-full px-2 py-0.5 font-medium">IA</span>
            </div>
            <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
              Recibís un análisis de tu semana generado por inteligencia artificial cada <strong className="text-gray-600 dark:text-gray-300">viernes a primera hora</strong>. Incluye tareas completadas, tiempo por proyecto, insights de productividad y recomendaciones accionables.
            </p>
          </div>
          <Toggle on={weeklyEmail} onToggle={handleToggleWeekly} disabled={togglingW || !loaded} />
        </div>
        <div className="pt-4">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div>
              <p className="text-sm font-medium text-gray-700 dark:text-gray-300">Enviar resumen ahora</p>
              <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">Genera y envía el resumen de esta semana de forma inmediata.</p>
            </div>
            <button onClick={handleSendNow} disabled={sending}
              className="flex-shrink-0 flex items-center gap-2 bg-primary-50 dark:bg-primary-900/30 hover:bg-primary-100 dark:hover:bg-primary-900/50 text-primary-600 dark:text-primary-400 border border-primary-200 dark:border-primary-800 text-sm font-medium rounded-xl px-4 py-2 transition-colors disabled:opacity-50">
              {sending ? (
                <>
                  <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"/>
                  </svg>
                  Generando...
                </>
              ) : (
                <>
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-4 h-4">
                    <path d="M3.478 2.405a.75.75 0 00-.926.94l2.432 7.905H13.5a.75.75 0 010 1.5H4.984l-2.432 7.905a.75.75 0 00.926.94 60.519 60.519 0 0018.445-8.986.75.75 0 000-1.218A60.517 60.517 0 003.478 2.405z" />
                  </svg>
                  Enviar ahora
                </>
              )}
            </button>
          </div>
          {sendMsg.text && (
            <p className={`mt-3 text-sm rounded-lg px-3 py-2 ${sendMsg.error ? 'bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-400' : 'bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-400'}`}>
              {sendMsg.text}
            </p>
          )}
        </div>
      </div>

      {/* Interfaz */}
      <div className="bg-white dark:bg-gray-800 rounded-2xl border dark:border-gray-700 p-6">
        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-1">Interfaz</h2>
        <p className="text-xs text-gray-400 dark:text-gray-500 mb-5">Ajustes de la apariencia de la app.</p>
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1">
            <p className="text-sm font-medium text-gray-800 dark:text-gray-200 mb-1">Pizarra de notas</p>
            <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
              Muestra la pizarra desplegable entre la barra de navegación y el contenido, para anotar ideas y recordatorios rápidos. Si la desactivás, desaparece de toda la app (tus notas se conservan).
            </p>
          </div>
          <Toggle on={notesBoard} onToggle={handleToggleNotesBoard} disabled={togglingN || !loaded} />
        </div>
      </div>

      {/* Sugerencias y errores */}
      <div className="bg-white dark:bg-gray-800 rounded-2xl border dark:border-gray-700 p-6">
        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-1">Sugerencias y errores</h2>
        <p className="text-xs text-gray-400 dark:text-gray-500 mb-5">
          Contanos qué te gustaría que la app haga distinto, o qué encontraste que no funciona. Va directo al equipo que desarrolla BlissTracker — no lo ve la administración de tu workspace — y te puede contestar al mail de tu cuenta.
        </p>
        <form onSubmit={handleSendFeedback} className="space-y-3">
          <div className="flex gap-2">
            {[
              { id: 'SUGGESTION', label: 'Sugerencia', on: 'bg-primary-50 dark:bg-primary-900/30 border-primary-300 dark:border-primary-800 text-primary-700 dark:text-primary-400' },
              { id: 'BUG',        label: 'Error',      on: 'bg-red-50 dark:bg-red-900/30 border-red-300 dark:border-red-800 text-red-700 dark:text-red-400' },
            ].map(t => (
              <button
                key={t.id}
                type="button"
                onClick={() => setFbType(t.id)}
                className={`px-4 py-1.5 rounded-lg text-sm font-medium border transition-colors ${
                  fbType === t.id
                    ? t.on
                    : 'bg-white dark:bg-gray-700 border-gray-200 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-600'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <textarea
            value={fbMessage}
            onChange={e => setFbMessage(e.target.value)}
            placeholder={fbType === 'BUG' ? 'Describí el error que encontraste: qué estabas haciendo y qué pasó...' : 'Escribí tu sugerencia...'}
            rows={4}
            className="w-full border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-xl px-3 py-2.5 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-primary-500"
          />
          <div className="flex justify-end">
            <button type="submit" disabled={fbSending || !fbMessage.trim()}
              className="flex items-center gap-2 bg-primary-50 dark:bg-primary-900/30 hover:bg-primary-100 dark:hover:bg-primary-900/50 text-primary-600 dark:text-primary-400 border border-primary-200 dark:border-primary-800 text-sm font-medium rounded-xl px-4 py-2 transition-colors disabled:opacity-50">
              {fbSending ? (
                <>
                  <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"/>
                  </svg>
                  Enviando...
                </>
              ) : (
                <>
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-4 h-4">
                    <path d="M3.478 2.405a.75.75 0 00-.926.94l2.432 7.905H13.5a.75.75 0 010 1.5H4.984l-2.432 7.905a.75.75 0 00.926.94 60.519 60.519 0 0018.445-8.986.75.75 0 000-1.218A60.517 60.517 0 003.478 2.405z" />
                  </svg>
                  Enviar
                </>
              )}
            </button>
          </div>
        </form>
        {fbMsg.text && (
          <p className={`mt-3 text-sm rounded-lg px-3 py-2 ${fbMsg.error ? 'bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-400' : 'bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-400'}`}>
            {fbMsg.text}
          </p>
        )}
      </div>
    </>
  )
}
