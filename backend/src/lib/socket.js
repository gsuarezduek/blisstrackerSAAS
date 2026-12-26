const { Server } = require('socket.io')
const { verifyToken } = require('./jwt')
const { sessionRevoked } = require('./sessionFreshness')
const { isAllowedOrigin } = require('./corsOrigins')
const prisma = require('./prisma')
const { channelAccessError } = require('./chatChannelAccess')

let io = null

// Canales de voz (WebRTC mesh) — estado efímero, SOLO en memoria de este proceso:
// se pierde en cada restart/deploy y no escala a múltiples instancias del backend
// (Railway hoy corre un único proceso). Si en el futuro se migra a multi-instancia,
// esto necesitaría moverse a un store compartido (ej. Redis) además de sumar el
// adapter de Redis a socket.io para que emitTo/broadcastPresence sigan funcionando
// entre procesos — no implementado ahora, deuda conocida y anotada.
// channelId(Number) -> { workspaceId, participants: Map<socketId, {userId, name, muted}> }
const voiceRooms = new Map()

// Personas únicas conectadas a una sala (dedupeadas por userId, no por socket —
// alguien con dos pestañas abiertas no debe aparecer duplicado en la vista previa).
function roomParticipantsList(channelId) {
  const room = voiceRooms.get(channelId)
  if (!room) return []
  const byUser = new Map()
  for (const p of room.participants.values()) {
    if (!byUser.has(p.userId)) byUser.set(p.userId, { userId: p.userId, name: p.name })
  }
  return [...byUser.values()]
}

function broadcastPresence(channelId) {
  const room = voiceRooms.get(channelId)
  const participants = roomParticipantsList(channelId)
  emitTo(`workspace:${room?.workspaceId}`, 'voice:presence', { channelId, count: participants.length, participants })
}

// Compartida por voice:leave y por la limpieza en disconnect. Un socket solo puede
// estar en una sala de voz a la vez (socket.data.voiceChannelId).
function leaveVoiceRoom(socket, channelId) {
  const room = voiceRooms.get(channelId)
  if (!room?.participants.has(socket.id)) return
  room.participants.delete(socket.id)
  socket.leave(`voice:${channelId}`)
  socket.to(`voice:${channelId}`).emit('voice:peer-left', { socketId: socket.id })
  if (room.participants.size === 0) voiceRooms.delete(channelId)
  broadcastPresence(channelId)
  if (socket.data.voiceChannelId === channelId) socket.data.voiceChannelId = null
}

// Handshake: el JWT dice quién es, la base dice qué puede. Igual que
// `resolveWorkspace` para HTTP: membresía activa, rol real y workspace no
// suspendido. Antes se usaba el `role` del JWT, que queda congelado hasta 12 h:
// alguien degradado de admin seguía entrando a los canales privados.
async function authenticateSocket(socket) {
  const token = socket.handshake.auth?.token
  if (!token) throw new Error('No token provided')
  const decoded = verifyToken(token) // { userId, workspaceId, role, isSuperAdmin, ... }
  if (await sessionRevoked(decoded)) throw new Error('Unauthorized')
  const workspace = await prisma.workspace.findUnique({
    where: { id: decoded.workspaceId },
    select: {
      id: true, status: true,
      members: { where: { userId: decoded.userId }, take: 1, select: { role: true, active: true } },
    },
  })
  const member = workspace?.members?.[0]
  if (!workspace || !member?.active) throw new Error('Unauthorized')
  if ((workspace.status === 'suspended' || workspace.status === 'cancelled') && !decoded.isSuperAdmin) {
    throw new Error('Unauthorized')
  }
  socket.user = { ...decoded, workspaceId: workspace.id, role: member.role }
  socket.member = member
  // Copia en `data`: es lo único que `fetchSockets()` expone de cada socket, y lo
  // necesita revalidateChannelRooms para decidir sin volver a leer el token.
  socket.data.access = { userId: decoded.userId, member }
}

// `req` mínimo para reusar los criterios de permiso de las rutas HTTP.
function accessReq(socket) {
  return { user: { userId: socket.user.userId }, workspaceMember: socket.member }
}

function memberRoom(workspaceId, userId) {
  return `member:${workspaceId}:${userId}`
}

// `to` tiene que ser otro socket de la sala de voz en la que está quien envía, y
// esa sala tiene que ser de su workspace.
function canRelayVoiceSignal(socket, to) {
  const room = voiceRooms.get(socket.data?.voiceChannelId)
  if (!room || room.workspaceId !== socket.user.workspaceId) return false
  return to !== socket.id && room.participants.has(socket.id) && room.participants.has(to)
}

// Tiempo real del chat: se monta sobre el mismo `httpServer` de Express (Railway
// corre un proceso persistente, no serverless) — no es infraestructura nueva.
// Rooms: `user:<id>` y `workspace:<id>` se unen automáticamente al conectar;
// `channel:<id>` se une explícitamente al abrir ese canal en la UI (valida que
// el canal sea del mismo workspace del token antes de unir, para no filtrar
// mensajes entre workspaces). `voice:<id>` es la señalización de un canal de voz
// (ver eventos voice:* más abajo) — independiente de `channel:<id>`, a propósito:
// esa se une/abandona atada a que el panel de chat esté abierto, y una llamada de
// voz debe sobrevivir a que el panel se cierre.
function initSocket(httpServer) {
  io = new Server(httpServer, {
    // Defaults de socket.io (pingInterval 25s / pingTimeout 20s) declaran el socket
    // muerto ~45s después del último pong — muy poco para tablets/celulares, donde el
    // navegador (sobre todo iOS Safari) suspende los timers de JS en cuanto la pestaña
    // pasa a background y no vuelve a responder pings hasta que el usuario vuelve.
    // Con esto el server tolera ~90s de pestaña en background antes de tirar el socket,
    // así una reconexión de "cambié de pestaña un toque" la resuelve el propio
    // socket.io-client solo, sin que se note del lado del cliente. El costo es tardar
    // más en notar a alguien que cerró la pestaña de golpe (ventana de voz-presence un
    // poco más lenta en limpiarse) — trade-off aceptable acá.
    pingInterval: 25000,
    pingTimeout: 60000,
    cors: {
      origin: (origin, callback) => {
        if (isAllowedOrigin(origin)) return callback(null, true)
        callback(new Error('Not allowed by CORS'))
      },
      credentials: true,
    },
  })

  io.use(async (socket, next) => {
    try {
      await authenticateSocket(socket)
      next()
    } catch {
      next(new Error('Unauthorized'))
    }
  })

  io.on('connection', (socket) => registerSocketHandlers(socket))

  return io
}

function registerSocketHandlers(socket) {
  const { userId, workspaceId } = socket.user
  socket.join(`user:${userId}`)
  socket.join(`workspace:${workspaceId}`)
  // Sala de ESTA membresía: para cortar a una persona en un workspace (baja, cambio
  // de rol) sin tocar sus sockets de otras empresas. Ver disconnectMemberSockets.
  socket.join(memberRoom(workspaceId, userId))

  // Snapshot de presencia de voz de este workspace, para que un cliente recién
  // conectado (o reconectado) pinte los badges/vistas previas de "quién está"
  // sin esperar el próximo voice:presence — no requiere unirse a ninguna sala.
  const snapshot = [...voiceRooms.entries()]
    .filter(([, room]) => room.workspaceId === workspaceId)
    .map(([channelId]) => {
      const participants = roomParticipantsList(channelId)
      return { channelId, count: participants.length, participants }
    })
  socket.emit('voice:presence:snapshot', snapshot)

  socket.on('join-channel', async (channelId) => {
    const id = Number(channelId)
    if (!id) return
    try {
      const channel = await prisma.chatChannel.findFirst({
        where: { id, workspaceId },
        select: { id: true, isPrivate: true, projectId: true },
      })
      if (!channel) return
      // Mismo criterio que las rutas HTTP (lib/chatChannelAccess.js): canal privado
      // y canal de proyecto privado. El rol es el de la base, leído en el handshake.
      if (await channelAccessError(accessReq(socket), channel)) return
      socket.join(`channel:${id}`)
    } catch (err) {
      console.error('[socket] Error en join-channel:', err.message)
    }
  })

  socket.on('leave-channel', (channelId) => {
    const id = Number(channelId)
    if (id) socket.leave(`channel:${id}`)
  })

  // "Fulano está escribiendo..." — 100% efímero, sin persistencia ni chequeo contra
  // la DB (relay de bajo riesgo, ya acotado a quien esté unido a `channel:<id>` vía
  // join-channel, que sí valida privacidad). `socket.to` excluye al emisor solo.
  socket.on('chat:typing', (channelId) => {
    const id = Number(channelId)
    if (!id) return
    // Solo quien ya está en la sala (join-channel validó el acceso). Sin esto,
    // cualquiera podía anunciarse en un canal que no puede abrir.
    if (!socket.rooms.has(`channel:${id}`)) return
    socket.to(`channel:${id}`).emit('chat:typing', { channelId: id, userId: socket.user.userId, name: socket.user.name })
  })

  // Canales de voz — señalización WebRTC (mesh: cada peer negocia directo con
  // cada otro peer, el servidor solo rutea SDP/ICE sin interpretarlos).
  socket.on('voice:join', async (channelId) => {
    const id = Number(channelId)
    if (!id) return
    try {
      const channel = await prisma.chatChannel.findFirst({
        where: { id, workspaceId },
        select: { id: true, medium: true, isPrivate: true, projectId: true },
      })
      if (!channel || channel.medium !== 'voice') return
      if (await channelAccessError(accessReq(socket), channel)) return

      // Un socket solo puede estar en una sala de voz a la vez — si ya estaba en
      // otra, se lo saca primero (evita salas huérfanas si el cliente no llamó a
      // voice:leave antes de unirse a esta).
      if (socket.data.voiceChannelId && socket.data.voiceChannelId !== id) {
        leaveVoiceRoom(socket, socket.data.voiceChannelId)
      }

      if (!voiceRooms.has(id)) voiceRooms.set(id, { workspaceId, participants: new Map() })
      const room = voiceRooms.get(id)

      // Roster ANTES de sumarme, enviado solo a mí: el que se une es siempre quien
      // ofrece (offer) a cada participante existente — regla fija para evitar
      // glare en un mesh (dos ofertas cruzándose al mismo tiempo).
      const roster = [...room.participants.entries()].map(([socketId, p]) => ({ socketId, ...p }))
      socket.emit('voice:roster', { channelId: id, participants: roster })

      room.participants.set(socket.id, { userId: socket.user.userId, name: socket.user.name, muted: false })
      socket.data.voiceChannelId = id
      socket.join(`voice:${id}`)
      socket.to(`voice:${id}`).emit('voice:peer-joined', { socketId: socket.id, userId: socket.user.userId, name: socket.user.name, muted: false })
      broadcastPresence(id)
    } catch (err) {
      console.error('[socket] Error en voice:join:', err.message)
    }
  })

  socket.on('voice:leave', (channelId) => {
    const id = Number(channelId)
    if (id) leaveVoiceRoom(socket, id)
  })

  // Relay punto a punto (nunca broadcast a la sala): en mesh cada par de peers
  // negocia su propia oferta/respuesta/candidatos ICE. Solo entre dos sockets de
  // la MISMA sala de voz: antes `to` era cualquier sala (un `workspace:<id>` o
  // `user:<id>` de otra empresa) y el cliente de destino armaba el peer y
  // respondía solo, con el micrófono abierto.
  socket.on('voice:signal', ({ to, signal } = {}) => {
    if (typeof to !== 'string' || !signal) return
    if (!canRelayVoiceSignal(socket, to)) {
      console.warn(`[socket] voice:signal descartado: user ${socket.user.userId} (ws ${socket.user.workspaceId}) hacia ${to} fuera de su sala de voz`)
      return
    }
    io.to(to).emit('voice:signal', { from: socket.id, signal })
  })

  socket.on('voice:mute', ({ channelId, muted } = {}) => {
    const room = voiceRooms.get(Number(channelId))
    const participant = room?.participants.get(socket.id)
    if (!participant) return
    participant.muted = !!muted
    socket.to(`voice:${channelId}`).emit('voice:peer-muted', { socketId: socket.id, muted: participant.muted })
  })

  socket.on('disconnect', () => {
    if (socket.data.voiceChannelId) leaveVoiceRoom(socket, socket.data.voiceChannelId)
  })
}

// No-op si el socket todavía no se inicializó (ej. tests, que no levantan el server real).
function emitTo(room, event, payload) {
  io?.to(room).emit(event, payload)
}

// Corta los sockets de una persona en UN workspace (baja, cambio de rol). El
// cliente reconecta solo y el handshake vuelve a leer la membresía: si sigue
// activa entra con el rol nuevo, si no queda afuera. Sus otros workspaces no se tocan.
function disconnectMemberSockets(workspaceId, userId) {
  io?.in(memberRoom(workspaceId, userId)).disconnectSockets(true)
}

// Saca de `channel:<id>` a los sockets que ya no pasan channelAccessError: el
// permiso se mira al unirse (join-channel), así que cuando cambia después —un canal
// o un proyecto que pasa a privado, alguien que sale del equipo— quien ya estaba
// adentro seguía recibiendo los mensajes en vivo. `where` es el de chatChannel
// (por ejemplo `{ id }` o `{ projectId }`). Best-effort: quien llama no espera.
async function revalidateChannelRooms(where) {
  if (!io) return
  const channels = await prisma.chatChannel.findMany({ where, select: { id: true, isPrivate: true, projectId: true } })
  for (const channel of channels) {
    const room = `channel:${channel.id}`
    for (const s of await io.in(room).fetchSockets()) {
      const access = s.data?.access
      const req = access ? { user: { userId: access.userId }, workspaceMember: access.member } : null
      if (!req || await channelAccessError(req, channel)) s.leave(room)
    }
  }
}

// Corta TODOS los sockets de una persona (cambio o reset de contraseña, baja global
// desde SuperAdmin): la sesión cambió en todas sus empresas.
function disconnectUserSockets(userId) {
  io?.in(`user:${userId}`).disconnectSockets(true)
}

// Cierre ordenado (lib/gracefulShutdown.js): corta los sockets y el engine. Sin esto,
// `server.close()` esperaba a que cada cliente se fuera solo.
async function closeSocketServer() {
  if (!io) return
  io.disconnectSockets(true)
  io.engine?.close()
}

// Para los tests: el estado de voz y el `io` se inyectan sin levantar un servidor.
const _test = {
  voiceRooms,
  setIo: (value) => { io = value },
}

module.exports = {
  initSocket, closeSocketServer, emitTo, disconnectMemberSockets, disconnectUserSockets, revalidateChannelRooms,
  authenticateSocket, registerSocketHandlers, canRelayVoiceSignal, memberRoom, _test,
}
