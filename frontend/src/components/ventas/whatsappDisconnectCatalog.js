// Por qué Meta cortó la conexión del número con la API y qué hacer, según el motivo
// que llega en el aviso `account_update` (WhatsappAccount.disconnectReason). Espejo
// de backend/src/lib/whatsappDisconnect.js: si cambia uno, cambiar el otro.

const RECONNECT_IN_CHAKRA = 'En Chakra, volvé a conectar el número.'
const AUTO_RECONNECT = 'Meta suele reconectarlo solo en unos minutos. Si no vuelve, conectalo de nuevo en Chakra.'

const REASONS = {
  PRIMARY_INACTIVITY: {
    cause: 'la app de WhatsApp Business del celular estuvo unos 14 días sin abrirse',
    steps: [
      'Abrí la app de WhatsApp Business en el celular de ese número.',
      'En Chakra, volvé a conectar el número por Coexistence (escaneando el QR desde la app).',
    ],
  },
  COMPANION_INACTIVITY: { cause: 'la conexión con la API pasó unos 30 días sin actividad', steps: [RECONNECT_IN_CHAKRA] },
  CHANGE_NUMBER: { cause: 'se cambió el número de teléfono en la app', steps: ['Conectá el número nuevo en Chakra y actualizalo acá, en "Editar".'] },
  USER_RE_REGISTERED: { cause: 'el número se volvió a registrar en la app (cambio de celular o reinstalación)', steps: [AUTO_RECONNECT] },
  ACCOUNT_OFFBOARDED: { cause: 'el número se volvió a registrar en la app (cambio de celular o reinstalación)', steps: [AUTO_RECONNECT] },
  BUSINESS_DOWNGRADE: { cause: 'la cuenta pasó de WhatsApp Business a WhatsApp común', steps: ['Volvé a usar la app de WhatsApp Business en el celular.', RECONNECT_IN_CHAKRA] },
  ACCOUNT_DISCONNECTED: { cause: 'alguien desconectó el número desde la app del celular', steps: [RECONNECT_IN_CHAKRA] },
  PARTNER_REMOVED: { cause: 'la cuenta de WhatsApp dejó de estar compartida con Chakra', steps: [RECONNECT_IN_CHAKRA] },
  PARTNER_APP_UNINSTALLED: { cause: 'se le quitó el permiso a Chakra sobre la cuenta de WhatsApp', steps: [RECONNECT_IN_CHAKRA] },
  ACCOUNT_DELETED: { cause: 'se borró la cuenta de WhatsApp Business', steps: ['Revisá la cuenta en Meta y en Chakra.'] },
}

const FALLBACK = { cause: 'Meta cortó la conexión del número con la API', steps: [RECONNECT_IN_CHAKRA] }
const CLOSING_STEP = 'Listo: el aviso se va solo cuando vuelva a entrar un mensaje.'

export function describeDisconnect(reasonKey) {
  const known = REASONS[reasonKey] || FALLBACK
  return { cause: known.cause, steps: [...known.steps, CLOSING_STEP] }
}
