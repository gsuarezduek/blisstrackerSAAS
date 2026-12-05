// Escapa texto para meterlo en HTML armado a mano: las ventanas de impresión
// (`window.open` + `document.write`) y cualquier plantilla en string. Todo dato que
// escribió una persona (nombres, títulos, descripciones) pasa por acá; sin esto,
// un nombre como `<img src=x onerror=...>` corre en el origen de la app, donde
// vive el token de sesión.
//
// Para HTML enriquecido que SÍ tiene que conservar formato, usar
// `DOMPurify.sanitize`, no esto.
const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => MAP[c])
}
