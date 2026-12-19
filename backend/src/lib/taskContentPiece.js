// Pieza de Contenido vinculada a una tarea (Task.contentPieceId, solo las que vienen
// de "Enviar al dashboard"). Es el select ÚNICO que viaja con la tarea a todos lados
// —Dashboard (tasks/_shared.js, workdays.controller.js) y perfil de la persona
// (users.controller.js)— para que la tarjeta de la tarea diga de qué pieza es sin
// abrir Contenido: título, estado, redes, fecha de publicación y una miniatura.
//
// - `scheduledDate` además ordena el Backlog por urgencia de publicación.
// - `networks` es el string JSON de la columna; el frontend lo parsea
//   (frontend/src/components/contenido/TaskContentPieceLink.jsx).
// - `assets`: solo el primero que sirve de miniatura (imagen, o video con póster).
//   Select explícito a propósito: un asset puede traer `imageData` (bytes, fallback
//   sin R2) y no debe viajar en cada tarea. Con `publicId` el frontend arma la URL
//   pública /api/public/content-asset/:publicId — la misma que usa la pieza.
// - `deletedAt`: una pieza en la papelera no tiene a dónde linkear.
const TASK_CONTENT_PIECE_SELECT = {
  id: true,
  title: true,
  status: true,
  networks: true,
  scheduledDate: true,
  deletedAt: true,
  assets: {
    where: {
      status: 'ready',
      OR: [{ kind: 'image' }, { kind: 'video', posterKey: { not: null } }],
    },
    orderBy: [{ order: 'asc' }, { id: 'asc' }],
    take: 1,
    select: { publicId: true, kind: true },
  },
}

module.exports = { TASK_CONTENT_PIECE_SELECT }
