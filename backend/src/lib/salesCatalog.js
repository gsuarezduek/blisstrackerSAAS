// Catálogo único del módulo Ventas (CRM).
// Fuente de verdad de estados del lead, orígenes y tipos de evento del timeline.
// Espejo en el frontend: frontend/src/components/ventas/salesCatalog.js
// (mantener ambos en sync — el frontend usa labels/colores para el render).
//
// Para agregar un estado/origen nuevo: sumarlo acá y en el espejo. Además del
// catálogo base, cada workspace puede sumar orígenes propios (ver "Orígenes
// personalizados" más abajo). Nada más
// del sistema depende de valores hardcodeados (los controllers validan contra
// estas listas), por eso el CRM puede crecer sin tocar el resto del código.

// Estados del Lead. `order` define la posición en el pipeline (Kanban).
// isWon/isLost marcan los estados terminales (Ganado habilita "Crear Proyecto").
// `prob` = probabilidad de cierre (%) usada para el forecast ponderado del pipeline.
const LEAD_STATUSES = [
  { key: 'prospecto',  label: 'Prospecto',  color: 'gray',   order: 1, prob: 10 },
  { key: 'contactado', label: 'Contactado', color: 'blue',   order: 2, prob: 25 },
  { key: 'reunion',    label: 'Reunión',    color: 'indigo', order: 3, prob: 45 },
  { key: 'propuesta',  label: 'Propuesta',  color: 'amber',  order: 4, prob: 65 },
  { key: 'ganado',     label: 'Ganado',     color: 'green',  order: 5, prob: 100, isWon: true },
  { key: 'perdido',    label: 'Perdido',    color: 'red',    order: 6, prob: 0,   isLost: true },
]

// Orígenes del Lead (para estadísticas de canal a futuro).
const LEAD_ORIGINS = [
  { key: 'sitio_web',  label: 'Sitio Web' },
  { key: 'google_ads', label: 'Google Ads' },
  { key: 'meta_ads',   label: 'Meta Ads' },
  // Los cuatro siguientes los asigna sobre todo la atribución automática de las
  // conversaciones de WhatsApp (backend/src/lib/whatsappAttribution.js).
  { key: 'organico',       label: 'Orgánico (buscadores)' },
  { key: 'redes_sociales', label: 'Redes sociales' },
  { key: 'email',          label: 'Email' },
  { key: 'linkedin',   label: 'LinkedIn' },
  { key: 'referido',   label: 'Referido' },
  { key: 'cliente',    label: 'Cliente' },
  { key: 'whatsapp',   label: 'WhatsApp' },
  { key: 'evento',     label: 'Evento' },
  { key: 'llamada',    label: 'Llamada' },
  { key: 'directo_desconocido', label: 'Directo / desconocido' },
  { key: 'otro',       label: 'Otro' },
]

const LEAD_STATUS_KEYS = LEAD_STATUSES.map(s => s.key)
const LEAD_ORIGIN_KEYS = LEAD_ORIGINS.map(o => o.key)

// Estados no terminales (todavía "en juego"). Usado para la regla de negocio
// "un Contact no puede ser primaryContact de más de un Lead activo a la vez"
// (ver assertContactAvailable en controllers/ventas/_shared.js) y para
// resolver el lead vigente de un contacto que escribe por WhatsApp (Fase 2).
const ACTIVE_LEAD_STATUS_KEYS = LEAD_STATUSES.filter(s => !s.isWon && !s.isLost).map(s => s.key)

function isValidStatus(key) { return LEAD_STATUS_KEYS.includes(key) }
// Solo el catálogo base. Donde haya un workspace a mano, usar isValidOriginFor
// (incluye los orígenes personalizados).
function isValidOrigin(key) { return key == null || LEAD_ORIGIN_KEYS.includes(key) }
function statusMeta(key)    { return LEAD_STATUSES.find(s => s.key === key) || null }

// ── Orígenes personalizados del workspace ───────────────────────────────────
// `Workspace.salesCustomOrigins` = [{ key, label }] se suma al catálogo base
// (ej. "Claude Duet", "Grok": agentes que consiguen leads). La key es fija —
// es lo que guarda Lead.origin — y el label se puede renombrar. Las keys
// personalizadas llevan el prefijo `c_` para no chocar nunca con una key base
// que se agregue después.
const CUSTOM_ORIGIN_PREFIX = 'c_'
const MAX_CUSTOM_ORIGINS = 50
const MAX_ORIGIN_LABEL = 60

/** Los orígenes personalizados del workspace, saneados (tolera JSON roto o viejo). */
function customOriginsOf(workspace) {
  const raw = Array.isArray(workspace?.salesCustomOrigins) ? workspace.salesCustomOrigins : []
  const seen = new Set()
  const out = []
  for (const o of raw) {
    const key = typeof o?.key === 'string' ? o.key : ''
    const label = typeof o?.label === 'string' ? o.label.trim() : ''
    if (!key.startsWith(CUSTOM_ORIGIN_PREFIX) || !label || seen.has(key)) continue
    seen.add(key)
    out.push({ key, label: label.slice(0, MAX_ORIGIN_LABEL) })
  }
  return out
}

/** Catálogo completo del workspace: el base y después los personalizados (`custom: true`). */
function leadOriginsFor(workspace) {
  return [
    ...LEAD_ORIGINS.map(o => ({ key: o.key, label: o.label, custom: false })),
    ...customOriginsOf(workspace).map(o => ({ ...o, custom: true })),
  ]
}

function originKeysFor(workspace) { return leadOriginsFor(workspace).map(o => o.key) }

function isValidOriginFor(workspace, key) {
  return key == null || LEAD_ORIGIN_KEYS.includes(key) || customOriginsOf(workspace).some(o => o.key === key)
}

/** Key nueva para un label: `c_` + slug, con sufijo si ya existe. */
function makeCustomOriginKey(label, existingKeys = []) {
  const slug = String(label || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'origen'
  const base = `${CUSTOM_ORIGIN_PREFIX}${slug}`
  const taken = new Set(existingKeys)
  if (!taken.has(base)) return base
  for (let i = 2; ; i++) if (!taken.has(`${base}_${i}`)) return `${base}_${i}`
}

module.exports = {
  LEAD_STATUSES,
  LEAD_ORIGINS,
  LEAD_STATUS_KEYS,
  LEAD_ORIGIN_KEYS,
  ACTIVE_LEAD_STATUS_KEYS,
  isValidStatus,
  isValidOrigin,
  statusMeta,
  CUSTOM_ORIGIN_PREFIX,
  MAX_CUSTOM_ORIGINS,
  MAX_ORIGIN_LABEL,
  customOriginsOf,
  leadOriginsFor,
  originKeysFor,
  isValidOriginFor,
  makeCustomOriginKey,
}
