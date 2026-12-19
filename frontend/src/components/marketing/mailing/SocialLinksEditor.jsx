// Editor de una lista de redes (íconos con link) para los mails: lo usan el
// bloque "Redes" de una campaña y el pie de marca del proyecto. Las redes y los
// estilos son espejo de SOCIAL_NETWORKS / ICON_STYLES en
// backend/src/services/mailing/render.js, y los íconos son los PNG de
// public/mail-icons/<estilo>/<red>.png (los mismos que salen en el mail).
import { ArrowUp, ArrowDown, Trash2 } from 'lucide-react'
import { Icon } from '../../ui/Icon'
import { inputCls, btnGhost } from './ui'

export const SOCIAL_NETWORKS = [
  { key: 'instagram', label: 'Instagram', placeholder: '@usuario o URL del perfil' },
  { key: 'facebook',  label: 'Facebook',  placeholder: 'URL de la página' },
  { key: 'linkedin',  label: 'LinkedIn',  placeholder: 'https://www.linkedin.com/company/…' },
  { key: 'tiktok',    label: 'TikTok',    placeholder: '@usuario o URL del perfil' },
  { key: 'youtube',   label: 'YouTube',   placeholder: '@canal o URL del canal' },
  { key: 'x',         label: 'X',         placeholder: '@usuario o URL del perfil' },
  { key: 'threads',   label: 'Threads',   placeholder: '@usuario o URL del perfil' },
  { key: 'whatsapp',  label: 'WhatsApp',  placeholder: 'Número con código de país (5491155551234)' },
  { key: 'pinterest', label: 'Pinterest', placeholder: '@usuario o URL del perfil' },
  { key: 'website',   label: 'Sitio web', placeholder: 'cliente.com' },
  { key: 'email',     label: 'Email',     placeholder: 'hola@cliente.com' },
]

export const ICON_STYLES = [
  { key: 'color', label: 'Colores de cada red' },
  { key: 'dark',  label: 'Oscuro' },
  { key: 'gray',  label: 'Gris' },
]

const MAX_LINKS = 12

export function iconSrc(style, network) {
  return `/mail-icons/${style}/${network}.png`
}

const labelOf = key => SOCIAL_NETWORKS.find(n => n.key === key)?.label ?? key

/** Fila de íconos tal como se ve en el mail (para vistas compactas). */
export function SocialIconsPreview({ links, style }) {
  if (!links?.length) return null
  return (
    <div className="flex flex-wrap gap-1.5">
      {links.map((l, i) => <img key={i} src={iconSrc(style, l.network)} alt={labelOf(l.network)} title={labelOf(l.network)} className="w-6 h-6" />)}
    </div>
  )
}

/**
 * `links` es [{ network, url }]. Se agrega tocando el ícono de la red; el texto
 * puede ser la URL o el usuario: el backend lo normaliza al guardar.
 */
export default function SocialLinksEditor({ links, onChange, style = 'color' }) {
  const set = (i, url) => onChange(links.map((l, k) => (k === i ? { ...l, url } : l)))
  const remove = i => onChange(links.filter((_, k) => k !== i))
  const move = (i, d) => {
    const j = i + d
    if (j < 0 || j >= links.length) return
    const next = [...links];
    [next[i], next[j]] = [next[j], next[i]]
    onChange(next)
  }
  const used = new Set(links.map(l => l.network))

  return (
    <div className="space-y-2">
      {links.map((l, i) => (
        <div key={`${l.network}-${i}`} className="flex items-center gap-2">
          <img src={iconSrc(style, l.network)} alt="" className="w-7 h-7 shrink-0" />
          <input className={inputCls} value={l.url} aria-label={labelOf(l.network)}
            placeholder={SOCIAL_NETWORKS.find(n => n.key === l.network)?.placeholder}
            onChange={e => set(i, e.target.value)} />
          <div className="flex shrink-0">
            <button type="button" className={btnGhost} title="Subir" onClick={() => move(i, -1)} disabled={i === 0}><Icon as={ArrowUp} size={13} /></button>
            <button type="button" className={btnGhost} title="Bajar" onClick={() => move(i, 1)} disabled={i === links.length - 1}><Icon as={ArrowDown} size={13} /></button>
            <button type="button" className={btnGhost} title="Quitar" onClick={() => remove(i)}><Icon as={Trash2} size={13} /></button>
          </div>
        </div>
      ))}
      {links.length < MAX_LINKS && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="text-xs text-gray-500 mr-1">{links.length ? 'Sumar:' : 'Elegí las redes:'}</span>
          {SOCIAL_NETWORKS.filter(n => !used.has(n.key)).map(n => (
            <button key={n.key} type="button" title={n.label} aria-label={`Sumar ${n.label}`}
              onClick={() => onChange([...links, { network: n.key, url: '' }])}
              className="rounded-full opacity-70 hover:opacity-100 transition-opacity">
              <img src={iconSrc(style, n.key)} alt="" className="w-6 h-6" />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
