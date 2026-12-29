import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Lock } from 'lucide-react'
import { Icon } from '../ui/Icon'
import { Toggle } from '../../pages/preferences/shared'
import { liveOptions } from './portalSections'

const STATUS = {
  visible: { label: 'Lo ve',                 dot: 'bg-green-500', text: 'text-green-700 dark:text-green-400' },
  empty:   { label: 'Prendido, no aparece',  dot: 'bg-amber-500', text: 'text-amber-700 dark:text-amber-400' },
  off:     { label: 'Oculto',                dot: 'bg-gray-300 dark:bg-gray-600', text: 'text-gray-500 dark:text-gray-400' },
}

const linkCls = 'text-xs text-primary-600 dark:text-primary-400 hover:underline font-medium'

// Dónde se destraba una sección bloqueada. Preferencias es solo de admins.
function UnlockLink({ lockedAt, isAdmin, onGoSettings }) {
  if (lockedAt === 'settings') {
    return <button type="button" onClick={onGoSettings} className={linkCls}>Prender en Ajustes</button>
  }
  if (!isAdmin) return <span className="text-xs text-gray-400 dark:text-gray-500">Lo prende un admin</span>
  return <Link to={`/preferences?tab=${lockedAt}`} className={linkCls}>Prender en Preferencias</Link>
}

function StatusLine({ row }) {
  if (row.status === 'locked') {
    return (
      <p className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 mt-1">
        <Icon as={Lock} size={12} /> {row.note}
      </p>
    )
  }
  const s = STATUS[row.status]
  return (
    <p className={`flex items-center gap-1.5 text-xs mt-1 ${s.text}`}>
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${s.dot}`} aria-hidden="true" />
      <span><span className="font-medium">{s.label}</span>{row.note ? ` · ${row.note}` : ''}</span>
    </p>
  )
}

function LivePicker({ portal, project, canEdit, onSave }) {
  return (
    <div className="flex flex-wrap gap-1.5 mt-3">
      {liveOptions(project).map(s => {
        const on = portal.liveSections.includes(s.key)
        return (
          <button
            key={s.key} type="button" aria-pressed={on} disabled={!canEdit}
            onClick={() => onSave(prev => ({
              liveSections: prev.liveSections.includes(s.key)
                ? prev.liveSections.filter(k => k !== s.key)
                : [...prev.liveSections, s.key],
            }))}
            className={`text-xs px-2.5 py-1 rounded-full border disabled:cursor-default ${on
              ? 'bg-primary-50 dark:bg-primary-900/30 border-primary-200 dark:border-primary-800 text-primary-700 dark:text-primary-400'
              : 'border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400'}`}
          >
            {on ? '✓ ' : ''}{s.label}
          </button>
        )
      })}
    </div>
  )
}

/** Lista de todo lo que el portal puede mostrar, en el orden en que lo ve el cliente. */
export default function PortalVisibility({ groups, portal, project, canEdit, isAdmin, onSave, onGoSettings }) {
  const [pickingLive, setPickingLive] = useState(false)

  return (
    <div className="divide-y divide-gray-100 dark:divide-gray-700">
      {groups.map(g => (
        <section key={g.title} className="py-4 first:pt-0 last:pb-0 sm:grid sm:grid-cols-[7rem_1fr] sm:gap-4">
          <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200 mb-3 sm:mb-0">{g.title}</h3>
          <div className="space-y-4">
            {g.rows.map(row => (
              <div key={row.key} data-testid={`portal-row-${row.key}`}>
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-gray-800 dark:text-gray-200">{row.label}</p>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{row.what}</p>
                    <StatusLine row={row} />
                    {row.warning && <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">{row.warning}</p>}
                  </div>
                  <div className="shrink-0 text-right">
                    {row.status === 'locked' ? (
                      canEdit && <UnlockLink lockedAt={row.lockedAt} isAdmin={isAdmin} onGoSettings={onGoSettings} />
                    ) : row.key === 'live' ? (
                      <button type="button" aria-expanded={pickingLive} onClick={() => setPickingLive(v => !v)} className={linkCls}>
                        {pickingLive ? 'Listo' : canEdit ? 'Elegir' : 'Ver cuáles'}
                      </button>
                    ) : row.field ? (
                      <Toggle label={row.label} on={row.on} disabled={!canEdit} onToggle={() => onSave(prev => ({ [row.field]: !prev[row.field] }))} />
                    ) : (
                      <span className="text-xs text-gray-400 dark:text-gray-500">Siempre</span>
                    )}
                  </div>
                </div>
                {row.key === 'live' && pickingLive && (
                  <LivePicker portal={portal} project={project} canEdit={canEdit} onSave={onSave} />
                )}
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
