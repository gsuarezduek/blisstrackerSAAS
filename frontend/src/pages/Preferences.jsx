import { useState, useEffect } from 'react'
import Navbar from '../components/Navbar'
import api from '../api/client'
import { useAuth } from '../context/AuthContext'
import GlobalTab from './preferences/global'
import PersonalTab from './preferences/personal'
import ModulesTab from './preferences/modules'
import AgentsTab from './preferences/agents'

export default function Preferences() {
  const { user } = useAuth()
  // Admins arrancan en Globales (como siempre); el resto no tiene esa tab, arranca en Personales.
  // `?tab=` abre otra (lo usan los links de Agentes IA y el mail de la limpieza de
  // Contenido); una tab de admin pedida por alguien que no lo es se ignora.
  const [prefTab, setPrefTab] = useState(() => {
    const asked = new URLSearchParams(window.location.search).get('tab')
    const allowed = user?.isAdmin ? ['global', 'modules', 'personal', 'agents'] : ['personal', 'agents']
    if (allowed.includes(asked)) return asked
    return user?.isAdmin ? 'global' : 'personal'
  })
  const [weeklyEmail,  setWeeklyEmail]  = useState(true)
  const [dailyInsight, setDailyInsight] = useState(true)
  const [notesBoard,   setNotesBoard]   = useState(true)
  const [loaded,       setLoaded]       = useState(false)

  useEffect(() => {
    api.get('/profile').then(({ data }) => {
      setWeeklyEmail(data.weeklyEmailEnabled   ?? true)
      setDailyInsight(data.dailyInsightEnabled ?? true)
      setNotesBoard(data.notesBoardEnabled     ?? true)
      setLoaded(true)
    })
  }, [])

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <Navbar />
      <main className="max-w-2xl mx-auto px-4 py-8 space-y-6">

        <div className="mb-6">
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Preferencias</h1>
          <p className="text-gray-500 dark:text-gray-400 text-sm mt-1">Configurá cómo querés usar BlissTracker.</p>
        </div>

        {/* Tabs — Globales/Módulos solo admins; Personales/Agentes IA para todos */}
        <div className="mb-2">
          <select
            className="sm:hidden w-full px-3 py-2 rounded-xl border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-white text-sm font-medium focus:outline-none focus:ring-2 focus:ring-primary-500"
            value={prefTab}
            onChange={e => setPrefTab(e.target.value)}
          >
            {user?.isAdmin && <option value="global">Globales</option>}
            {user?.isAdmin && <option value="modules">Módulos</option>}
            <option value="personal">Personales</option>
            <option value="agents">Agentes IA</option>
          </select>
          <div className="hidden sm:flex gap-1 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl p-1 w-fit">
            {[
              ...(user?.isAdmin ? [{ id: 'global', label: 'Globales' }, { id: 'modules', label: 'Módulos' }] : []),
              { id: 'personal', label: 'Personales' },
              { id: 'agents', label: 'Agentes IA' },
            ].map(t => (
              <button
                key={t.id}
                onClick={() => setPrefTab(t.id)}
                className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                  prefTab === t.id
                    ? 'bg-primary-600 text-white'
                    : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {/* ── Tab: Globales (solo admins) ─────────────────────── */}
        {user?.isAdmin && prefTab === 'global' && <GlobalTab loaded={loaded} />}

        {/* ── Tab: Módulos (solo admins) ───────────────────────── */}
        {user?.isAdmin && prefTab === 'modules' && <ModulesTab loaded={loaded} />}

        {/* ── Tab: Personales ──────────────────────────────────── */}
        {prefTab === 'personal' && (
          <PersonalTab
            loaded={loaded}
            weeklyEmail={weeklyEmail}
            dailyInsight={dailyInsight}
            notesBoard={notesBoard}
            setWeeklyEmail={setWeeklyEmail}
            setDailyInsight={setDailyInsight}
            setNotesBoard={setNotesBoard}
          />
        )}

        {/* ── Tab: Agentes IA (MCP) — autoadministración, para todos ── */}
        {prefTab === 'agents' && <AgentsTab />}

      </main>
    </div>
  )
}
