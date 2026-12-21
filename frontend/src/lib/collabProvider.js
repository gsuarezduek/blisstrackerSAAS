import { HocuspocusProvider } from '@hocuspocus/provider'
import * as Y from 'yjs'

// Igual que Marketing/etc., `VITE_API_URL` es la base HTTP del backend (ej.
// `http://localhost:3001` en dev) — Hocuspocus necesita el esquema ws(s)://,
// no http(s)://, así que se convierte acá.
function buildCollabUrl() {
  const apiUrl = import.meta.env.VITE_API_URL || ''
  return `${apiUrl.replace(/^http/, 'ws')}/collab`
}

// Un Y.Doc + HocuspocusProvider por editor colaborativo abierto en pantalla —
// a diferencia del socket.io singleton de socket.js (un socket compartido para
// todo el chat/voz), acá cada `docKey` sincroniza un documento distinto, así que
// cada uno necesita su propia conexión. El provider trae su propio reconnect con
// backoff (equivalente al que socket.io-client ya maneja para el chat).
// `handlers` pasa directo a la configuración de HocuspocusProvider (onStatus,
// onAuthenticationFailed, onAwarenessUpdate, etc.) — el caller (CollaborativeRichTextEditor)
// los usa para reflejar conexión/presencia en estado de React.
export function createCollabProvider(docKey, handlers = {}) {
  const document = new Y.Doc()
  let provider = null
  let denied = false
  provider = new HocuspocusProvider({
    url: buildCollabUrl(),
    name: docKey,
    document,
    token: () => localStorage.getItem('token') || '',
    ...handlers,
    onAuthenticationFailed: (payload) => {
      denied = true
      handlers.onAuthenticationFailed?.(payload)
    },
    onClose: (payload) => {
      handlers.onClose?.(payload)
      reauthenticateIfDocumentClosed(provider, () => denied)
    },
  })
  return provider
}

// El servidor puede cerrar UN documento sin cerrar el WebSocket (`closeDoc` de
// backend/src/lib/collab/hocuspocusServer.js: ej. la hoja de la Situación de la
// cuenta que dejó de ser la actual, o que se borró). En Hocuspocus v3 eso le llega
// al provider como un mensaje CLOSE: queda sin autenticar pero no vuelve a pedir
// permiso, así que el editor seguía diciendo "Conectado" y lo que se escribía no
// se guardaba en ningún lado. Desengancharlo y volverlo a enganchar reenvía el
// token: si sigue teniendo permiso, resincroniza; si no, llega el rechazo con su
// motivo. Si el que se cerró es el WebSocket entero, el provider ya reconecta solo
// (y re-autentica al abrir), así que acá no se hace nada. Tras un rechazo no se
// reintenta, para no quedar en un ciclo.
function reauthenticateIfDocumentClosed(provider, wasDenied) {
  if (!provider || wasDenied()) return
  if (provider.configuration.websocketProvider?.status !== 'connected') return
  setTimeout(() => {
    if (wasDenied()) return
    provider.detach()
    provider.attach()
  }, 0)
}
