// Qué ve el cliente en su portal, sección por sección, con el MISMO orden y los
// mismos nombres que usa el portal (pages/ClientPortal.jsx `buildSections`). Es la
// fuente de la pestaña "Portal del cliente" de la ficha del proyecto: si cambia un
// nombre allá, cambiarlo acá.

// Mismas claves que SECTION_KEYS en backend/src/controllers/monthlyReport/_shared.js
// (labels espejo de SECTION_CATALOG en marketing/InformesTabParts.jsx).
export const LIVE_SECTIONS = [
  { key: 'objectives',  label: 'Objetivos' },
  { key: 'analytics',   label: 'Analítica web (GA4)' },
  { key: 'performance', label: 'Performance web' },
  { key: 'geo',         label: 'Presencia en IA (GEO)' },
  { key: 'seo',         label: 'Rendimiento del sitio (Search Console)' },
  { key: 'keywords',    label: 'Posicionamiento SEO (keywords)' },
  { key: 'authority',   label: 'Autoridad y enlaces' },
  { key: 'email',       label: 'Email marketing' },
  { key: 'instagram',   label: 'Instagram' },
  { key: 'tiktok',      label: 'TikTok' },
  { key: 'linkedin',    label: 'LinkedIn' },
  { key: 'facebook',    label: 'Facebook' },
  { key: 'metaAds',     label: 'Meta Ads' },
  { key: 'googleAds',   label: 'Google Ads' },
  { key: 'chatgptAds',  label: 'ChatGPT Ads' },
  { key: 'competitors', label: 'Competidores' },
  { key: 'tasks',       label: 'Trabajo realizado' },
]

// Espejo de NON_MARKETING_SECTION_KEYS del backend: con Marketing apagado en la
// cuenta es lo único que el cliente puede ver en "Métricas en vivo".
const NON_MARKETING_SECTION_KEYS = ['tasks']

export function liveOptions(project) {
  return project?.marketingEnabled !== false
    ? LIVE_SECTIONS
    : LIVE_SECTIONS.filter(s => NON_MARKETING_SECTION_KEYS.includes(s.key))
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

// Estado de un interruptor común. `count` null = no se pudo contar: no se afirma
// que esté vacío.
function toggleRow({ on, count, emptyNote, visibleNote, ...row }) {
  if (!on) return { ...row, on, status: 'off' }
  if (count === 0) return { ...row, on, status: 'empty', note: emptyNote }
  return { ...row, on, status: 'visible', note: count == null ? null : visibleNote?.(count) }
}

/**
 * Filas de la configuración agrupadas como las ve el cliente. `status`:
 *   visible  el cliente lo ve
 *   empty    prendido, pero no hay nada cargado y el portal no lo muestra
 *   off      oculto por decisión nuestra
 *   locked   no se puede prender desde acá; `lockedAt` dice dónde
 *            ('settings' = Ajustes del proyecto, 'modules' / 'global' = Preferencias)
 */
export function buildPortalGroups({ portal, counts, project, contenidoFlag, whatsappFlag }) {
  const c = counts || {}
  const activeContacts = (portal.contacts || []).filter(x => x.active)

  let content
  const contentBase = { key: 'content', field: 'contentEnabled', label: 'Piezas y aprobación', what: 'El calendario de contenido, para que el cliente apruebe o pida cambios.' }
  if (!contenidoFlag) {
    content = { ...contentBase, status: 'locked', note: 'El módulo Contenido está apagado en el workspace.', lockedAt: 'modules' }
  } else if (project.contenidoEnabled === false) {
    content = { ...contentBase, status: 'locked', note: 'Contenido está apagado en esta cuenta.', lockedAt: 'settings' }
  } else {
    content = toggleRow({
      ...contentBase, on: portal.contentEnabled, count: c.content,
      emptyNote: 'Todavía no hay piezas cargadas.',
      visibleNote: n => plural(n, 'pieza', 'piezas'),
    })
    if (content.status === 'visible' && !activeContacts.some(x => x.canApprove !== false)) {
      content.warning = 'Ningún contacto puede aprobar. Dale el permiso abajo, en "Quién entra".'
    }
  }

  const options = liveOptions(project)
  const liveCount = portal.liveSections.filter(k => options.some(o => o.key === k)).length
  const live = {
    key: 'live', label: 'Métricas en vivo', what: 'Los números del mes en curso, al día de hoy.',
    status: liveCount > 0 ? 'visible' : 'off',
    note: liveCount > 0 ? `${liveCount} de ${options.length}` : null,
    ...(project.marketingEnabled === false
      ? { warning: 'Marketing está apagado en esta cuenta: solo se puede mostrar "Trabajo realizado".', lockedAt: 'settings' }
      : {}),
  }

  const filesBase = { key: 'files', field: 'showFiles', label: 'Archivos', what: 'La Nube del proyecto: los mismos archivos que ve el equipo, para ver y descargar.' }
  const files = project.filesEnabled === false
    ? { ...filesBase, status: 'locked', note: 'La Nube está apagada para todos los proyectos.', lockedAt: 'global' }
    : {
        ...filesBase, on: portal.showFiles, status: portal.showFiles ? 'visible' : 'off',
        // El portal muestra Archivos aunque esté vacío: no es un "empty".
        note: portal.showFiles && c.files != null ? (c.files === 0 ? 'Sin archivos todavía' : plural(c.files, 'archivo', 'archivos')) : null,
      }

  const briefsBase = { key: 'briefs', field: 'showBriefs', label: 'Briefs', what: 'Las respuestas cargadas en los cuestionarios de la cuenta.' }
  const briefs = project.briefsEnabled === false
    ? { ...briefsBase, status: 'locked', note: 'Briefs está apagado en esta cuenta.', lockedAt: 'settings' }
    : toggleRow({
        ...briefsBase, on: portal.showBriefs, count: c.briefs,
        emptyNote: 'Todavía no hay briefs respondidos.',
        visibleNote: n => plural(n, 'brief', 'briefs'),
      })

  const groups = [
    { title: 'Inicio', rows: [
      toggleRow({
        key: 'meetings', field: 'showMeetings', label: 'Próxima reunión', what: 'Solo la fecha y el título.',
        on: portal.showMeetings, count: c.upcomingMeetings,
        emptyNote: 'No hay una próxima reunión con el cliente cargada.',
      }),
      toggleRow({
        key: 'objectives', field: 'showObjectives', label: 'Objetivos', what: 'Cómo viene el cumplimiento de los objetivos de la cuenta.',
        on: portal.showObjectives, count: c.objectives,
        emptyNote: 'No hay objetivos cargados en Marketing.',
        visibleNote: n => plural(n, 'objetivo', 'objetivos'),
      }),
    ] },
    { title: 'Contenido', rows: [content] },
    { title: 'Resultados', rows: [
      {
        key: 'reports', label: 'Informes mensuales', what: 'Los informes publicados. Se muestran siempre; los borradores, nunca.',
        ...(c.reports === 0
          ? { status: 'empty', note: 'Todavía no hay informes publicados.' }
          : { status: 'visible', note: c.reports == null ? null : plural(c.reports, 'publicado', 'publicados') }),
      },
      live,
    ] },
    { title: 'Proyecto', rows: [
      toggleRow({
        key: 'team', field: 'showTeam', label: 'Equipo', what: 'Foto, nombre y rol de quienes trabajan en la cuenta.',
        on: portal.showTeam, count: c.team,
        emptyNote: 'El proyecto no tiene personas en el equipo.',
        visibleNote: n => plural(n, 'persona', 'personas'),
      }),
      toggleRow({
        key: 'history', field: 'showMeetingHistory', label: 'Historial de reuniones',
        what: 'Todas las reuniones con el cliente, con sus notas y pendientes.',
        on: portal.showMeetingHistory, count: c.meetings,
        emptyNote: 'No hay reuniones con el cliente cargadas.',
        visibleNote: n => plural(n, 'reunión', 'reuniones'),
      }),
      files,
      briefs,
    ] },
  ]

  // Sin el flag el workspace no tiene WhatsApp por proyecto: no se ofrece.
  if (whatsappFlag) {
    const base = { key: 'whatsapp', field: 'whatsappEnabled', label: 'Conversaciones y bot', what: 'La bandeja del número del proyecto y el entrenamiento de su bot, según el permiso de cada contacto.' }
    const allowed = activeContacts.filter(x => x.whatsappInbox || x.whatsappBot).length
    groups.push({ title: 'WhatsApp', rows: [
      project.whatsappEnabled !== true
        ? { ...base, status: 'locked', note: 'WhatsApp está apagado en esta cuenta.', lockedAt: 'settings' }
        : toggleRow({
            ...base, on: portal.whatsappEnabled === true, count: allowed,
            emptyNote: 'Ningún contacto tiene permiso. Dáselo abajo, en "Quién entra".',
            visibleNote: n => plural(n, 'contacto con permiso', 'contactos con permiso'),
          }),
    ] })
  }

  return groups
}

// Link sugerido al crear el portal, a partir del nombre del proyecto.
export function suggestSlug(name) {
  return String(name || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 40).replace(/-+$/, '')
}
