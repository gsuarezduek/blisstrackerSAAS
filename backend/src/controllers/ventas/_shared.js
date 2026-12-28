// Helpers compartidos por los controllers del módulo Ventas (CRM).
const prisma = require('../../lib/prisma')
const { activeAccount, conversationScopeWhere } = require('../../lib/whatsappScope')
const { ACTIVE_LEAD_STATUS_KEYS } = require('../../lib/salesCatalog')
const { isConversationUnread, lastUnreadableMessageIds } = require('../../lib/whatsappRead')

// Includes reutilizables (shape estable devuelto al frontend).
const OWNER_SELECT = { select: { id: true, name: true, avatar: true } }

// Próximas acciones pendientes primero (por fecha, sin fecha al final), luego resueltas.
const ACTIONS_INCLUDE = {
  include: { owner: OWNER_SELECT, doneBy: OWNER_SELECT },
  orderBy: [{ status: 'asc' }, { dueAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
}

// `pdfKey` (dónde vive el PDF final en R2) no sale nunca en la API: para saber si hay PDF está `pdfName`.
const PROPOSAL_INCLUDE = {
  omit: { pdfKey: true },
  include: { createdBy: OWNER_SELECT, pdfUploadedBy: { select: { id: true, name: true } } },
}

const LEAD_LIST_INCLUDE = {
  company:        { select: { id: true, name: true, website: true, industry: true } },
  primaryContact: { select: { id: true, name: true, title: true, email: true, phone: true } },
  owner:          OWNER_SELECT,
  actions:        { where: { status: 'pending' }, ...ACTIONS_INCLUDE },
}

const LEAD_DETAIL_INCLUDE = {
  company:        { include: { contacts: { orderBy: { name: 'asc' } } } },
  primaryContact: true,
  owner:          OWNER_SELECT,
  createdBy:      OWNER_SELECT,
  convertedProject: { select: { id: true, name: true, active: true } },
  activities:     { include: { user: OWNER_SELECT }, orderBy: { createdAt: 'desc' } },
  proposals:      { omit: { pdfKey: true }, orderBy: [{ version: 'desc' }] },
  researches:     { orderBy: { createdAt: 'desc' } },
  actions:        ACTIONS_INCLUDE,
}

/**
 * Registra un evento automático en el timeline del lead (LeadActivity kind='event').
 * Nunca lanza (best-effort): un fallo del log no debe romper la operación principal.
 */
async function logLeadEvent({ workspaceId, leadId, userId, type, content, meta = {} }) {
  try {
    await prisma.leadActivity.create({
      data: { workspaceId, leadId, userId: userId ?? null, kind: 'event', type, content, meta },
    })
  } catch (err) {
    console.error('[ventas] logLeadEvent error:', err.message)
  }
}

/** Keys en R2 de los PDF de propuestas que se van en cascada con un lead o una empresa. Juntarlas ANTES de borrar. */
async function proposalPdfKeys(where) {
  const rows = await prisma.proposal.findMany({ where: { ...where, pdfKey: { not: null } }, select: { pdfKey: true } })
  return rows.map(r => r.pdfKey)
}

/**
 * Un Contact no puede ser primaryContact de más de un Lead activo (no terminal)
 * a la vez — regla elegida para no dejar ambigua bajo cuál Lead se muestra/
 * notifica la conversación de WhatsApp de ese contacto (Fase 2 del plan).
 * `client` es `prisma` o un `tx` de transacción, según el caller. Lanza
 * {status: 409} si hay conflicto — el caller lo deja propagar a next(err).
 */
async function assertContactAvailable(client, { workspaceId, contactId, excludeLeadId }) {
  if (!contactId) return
  const conflict = await client.lead.findFirst({
    where: {
      workspaceId,
      primaryContactId: contactId,
      status: { in: ACTIVE_LEAD_STATUS_KEYS },
      ...(excludeLeadId ? { id: { not: excludeLeadId } } : {}),
    },
    select: { id: true, title: true, company: { select: { name: true } } },
  })
  if (conflict) {
    const label = conflict.title?.trim() || conflict.company?.name || `Lead #${conflict.id}`
    const err = new Error(`Este contacto ya es el principal de otro lead activo: "${label}"`)
    err.status = 409
    throw err
  }
}

/**
 * Adjunta `whatsapp: { connected, unread, lastMessageAt }` a cada lead de una
 * lista, resuelto por el contactId principal (ver "Fase 2" del plan de
 * WhatsApp). `unread` es el leído COMPARTIDO por el equipo, mismo criterio que la
 * bandeja y el número de la barra (lib/whatsappRead.js). Early-exit si el workspace no tiene WhatsApp conectado
 * o ningún lead tiene contacto principal, para no pagar la query de más.
 */
async function attachWhatsappStatus(leads, workspaceId) {
  const EMPTY = { connected: false, unread: false, lastMessageAt: null }
  const contactIds = [...new Set(leads.map(l => l.primaryContactId).filter(Boolean))]
  if (contactIds.length === 0) return leads.map(l => ({ ...l, whatsapp: EMPTY }))

  // El WhatsApp de Ventas (lib/whatsappScope.js): el de un proyecto no tiene leads.
  const account = await activeAccount(workspaceId, null, { select: { id: true } })
  if (!account) return leads.map(l => ({ ...l, whatsapp: EMPTY }))

  const conversations = await prisma.whatsappConversation.findMany({
    where: { ...conversationScopeWhere(workspaceId, null), contactId: { in: contactIds } },
    select: {
      id: true,
      contactId: true,
      lastMessageAt: true,
      lastReadMessageId: true,
      markedUnreadAt: true,
    },
  })
  const lastUnreadable = await lastUnreadableMessageIds(conversations.map(c => c.id))

  // Un contacto podría (en teoría) tener más de una conversación vinculada —
  // se toma la más reciente y "no leído" gana si cualquiera de las dos lo está.
  const byContact = new Map()
  for (const c of conversations) {
    const unread = isConversationUnread(c, lastUnreadable.get(c.id))
    const prev = byContact.get(c.contactId)
    const newer = !prev?.lastMessageAt || (c.lastMessageAt && c.lastMessageAt > prev.lastMessageAt)
    byContact.set(c.contactId, {
      connected: true,
      unread: unread || prev?.unread || false,
      lastMessageAt: newer ? c.lastMessageAt : prev.lastMessageAt,
    })
  }

  return leads.map(l => ({ ...l, whatsapp: (l.primaryContactId && byContact.get(l.primaryContactId)) || EMPTY }))
}

/**
 * Adjunta `lastActivityAt` a cada lead: el movimiento más reciente, sea lo que
 * sea (cambio de estado/responsable, próxima acción agregada/resuelta, nota,
 * propuesta o informe generado, conversión a proyecto, mensaje de WhatsApp).
 * `Lead.updatedAt` solo cubre parte de esos casos (ver controllers), así que se
 * combina con el máximo de `LeadActivity.createdAt` del lead (timeline, cubre
 * el resto) y, si ya viene adjunto, `whatsapp.lastMessageAt` (llamar DESPUÉS de
 * `attachWhatsappStatus` para reusar ese dato sin una query extra). Una sola
 * query agregada por leadId — sin N+1 aunque haya muchos leads.
 */
async function attachLastActivity(leads, workspaceId) {
  if (leads.length === 0) return leads

  const grouped = await prisma.leadActivity.groupBy({
    by: ['leadId'],
    where: { workspaceId, leadId: { in: leads.map(l => l.id) } },
    _max: { createdAt: true },
  })
  const lastEventByLead = new Map(grouped.map(g => [g.leadId, g._max.createdAt]))

  return leads.map(l => {
    const candidates = [l.updatedAt, lastEventByLead.get(l.id), l.whatsapp?.lastMessageAt]
      .filter(Boolean)
      .map(d => new Date(d).getTime())
    return { ...l, lastActivityAt: candidates.length ? new Date(Math.max(...candidates)) : l.updatedAt }
  })
}

module.exports = {
  PROPOSAL_INCLUDE, proposalPdfKeys,
  OWNER_SELECT, LEAD_LIST_INCLUDE, LEAD_DETAIL_INCLUDE, logLeadEvent, assertContactAvailable, attachWhatsappStatus, attachLastActivity,
}
