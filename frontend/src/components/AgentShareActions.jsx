import { ExternalLink } from 'lucide-react'
import { Icon } from './ui/Icon'

// Lo que dice el botón al pasar el mouse. Condicional a propósito: no está verificado
// si un agente compartido de Grok arrastra el conector de quien lo armó o queda sin
// conector (pregunta abierta 1 de docs/plans/agentes-carpetas-y-compartir.md). Lo que sí
// es cierto es que en BlissTracker cada uno trabaja con su propio token.
export const SHARE_HINT = 'Se abre el link para compartir que cargó su dueño. Si al agregarlo te pide conectar BlissTracker, usá tu propio token (Preferencias → Agentes IA): lo que haga va a quedar a tu nombre.'

/**
 * Insignia "Compartido" y botón "Agregar a mi cuenta" de un agente compartible
 * (ver "Agentes compartidos" en docs/claude/agentes-ia.md). No dibuja nada si el agente
 * no tiene `shareUrl` (el backend solo la manda con `shareable` encendido). En un agente
 * propio va solo la insignia: no tiene sentido agregarse uno mismo lo que ya tiene.
 *
 * `compact` para listas angostas (equipo del proyecto): el botón queda como ícono.
 * El click no sube: estas acciones suelen ir dentro de una fila que navega a la ficha.
 */
export default function AgentShareActions({ agent, compact = false, className = '' }) {
  if (!agent?.shareUrl) return null
  const stop = e => e.stopPropagation()
  return (
    <span className={`inline-flex items-center gap-1.5 flex-shrink-0 ${className}`}>
      <span className="text-[11px] px-2 py-0.5 rounded-full font-medium bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">
        Compartido
      </span>
      {!agent.isMine && (
        <a
          href={agent.shareUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={stop}
          title={SHARE_HINT}
          aria-label="Agregar a mi cuenta"
          className={compact
            ? 'w-6 h-6 inline-flex items-center justify-center rounded-md text-primary-600 dark:text-primary-400 hover:bg-primary-50 dark:hover:bg-primary-900/30'
            : 'inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1 rounded-lg bg-primary-600 hover:bg-primary-700 text-white'}
        >
          {compact ? <Icon as={ExternalLink} size={14} /> : <>Agregar a mi cuenta <Icon as={ExternalLink} size={12} /></>}
        </a>
      )}
    </span>
  )
}
