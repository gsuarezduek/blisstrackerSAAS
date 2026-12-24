// Avisos de Meta sobre la conexión del número con la API: eventos del webhook
// `account_update` (Chakra los reenvía en el mismo webhook que los mensajes) que
// la cortan o la restablecen, y qué decirle al equipo según el motivo.
//
// Referencia: developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/account_update/
// Espejo de los textos en frontend/src/components/ventas/whatsappDisconnectCatalog.js
// (si cambia uno, cambiar el otro).

const DISCONNECT_EVENTS = ['PARTNER_REMOVED', 'ACCOUNT_OFFBOARDED', 'PARTNER_APP_UNINSTALLED', 'ACCOUNT_DELETED']
// PARTNER_ADDED llega al terminar el alta (Embedded Signup), también cuando se
// vuelve a conectar un número desconectado.
const RECONNECT_EVENTS = ['ACCOUNT_RECONNECTED', 'PARTNER_ADDED']

const RECONNECT_IN_CHAKRA = 'En Chakra, volvé a conectar el número.'

// La clave es `disconnection_info.reason` cuando Meta lo manda (solo en un
// PARTNER_REMOVED de un número que usa la app y la API a la vez), si no el
// nombre del evento.
const REASONS = {
  // "The primary device was inactive for approximately 14 days."
  PRIMARY_INACTIVITY: {
    cause: 'la app de WhatsApp Business del celular estuvo unos 14 días sin abrirse',
    steps: [
      'Abrí la app de WhatsApp Business en el celular de ese número.',
      'En Chakra, volvé a conectar el número por Coexistence (escaneando el QR desde la app).',
    ],
  },
  // "A companion device was inactive for approximately 30 days."
  COMPANION_INACTIVITY: {
    cause: 'la conexión con la API pasó unos 30 días sin actividad',
    steps: [RECONNECT_IN_CHAKRA],
  },
  CHANGE_NUMBER: {
    cause: 'se cambió el número de teléfono en la app',
    steps: ['Conectá el número nuevo en Chakra y actualizalo acá, en "Editar".'],
  },
  USER_RE_REGISTERED: {
    cause: 'el número se volvió a registrar en la app (cambio de celular o reinstalación)',
    steps: ['Meta suele reconectarlo solo en unos minutos. Si no vuelve, conectalo de nuevo en Chakra.'],
  },
  ACCOUNT_OFFBOARDED: {
    cause: 'el número se volvió a registrar en la app (cambio de celular o reinstalación)',
    steps: ['Meta suele reconectarlo solo en unos minutos. Si no vuelve, conectalo de nuevo en Chakra.'],
  },
  BUSINESS_DOWNGRADE: {
    cause: 'la cuenta pasó de WhatsApp Business a WhatsApp común',
    steps: ['Volvé a usar la app de WhatsApp Business en el celular.', RECONNECT_IN_CHAKRA],
  },
  ACCOUNT_DISCONNECTED: {
    cause: 'alguien desconectó el número desde la app del celular',
    steps: [RECONNECT_IN_CHAKRA],
  },
  PARTNER_REMOVED: {
    cause: 'la cuenta de WhatsApp dejó de estar compartida con Chakra',
    steps: [RECONNECT_IN_CHAKRA],
  },
  PARTNER_APP_UNINSTALLED: {
    cause: 'se le quitó el permiso a Chakra sobre la cuenta de WhatsApp',
    steps: [RECONNECT_IN_CHAKRA],
  },
  ACCOUNT_DELETED: {
    cause: 'se borró la cuenta de WhatsApp Business',
    steps: ['Revisá la cuenta en Meta y en Chakra.'],
  },
}

const FALLBACK = { cause: 'Meta cortó la conexión del número con la API', steps: [RECONNECT_IN_CHAKRA] }

// El aviso se apaga solo: cualquier mensaje que vuelva a entrar prueba que anda
// (services/whatsappWebhookHealth.service.js#markWebhookAlive).
const CLOSING_STEP = 'Listo: el aviso se va solo cuando vuelva a entrar un mensaje.'

function isDisconnectEvent(name) { return DISCONNECT_EVENTS.includes(name) }
function isReconnectEvent(name) { return RECONNECT_EVENTS.includes(name) }

/** `event` es el `account_update` ya parseado (lib/whatsappProvider/chakra.js). */
function disconnectReasonKey(event) {
  return event?.reason || event?.event || null
}

/** { cause, steps } para un motivo guardado en `WhatsappAccount.disconnectReason`. */
function describeDisconnect(reasonKey) {
  const known = REASONS[reasonKey] || FALLBACK
  return { cause: known.cause, steps: [...known.steps, CLOSING_STEP] }
}

module.exports = {
  DISCONNECT_EVENTS,
  RECONNECT_EVENTS,
  isDisconnectEvent,
  isReconnectEvent,
  disconnectReasonKey,
  describeDisconnect,
}
