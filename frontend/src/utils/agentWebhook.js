// Interruptor de la UI del webhook de agentes — OCULTO (diciembre 2026).
//
// El webhook es el canal por el que BlissTracker le avisa a una URL del dueño cuando hay
// una novedad para su agente. Se ocultó porque hoy nadie tiene algo que lo reciba: los
// agentes se usan desde grok.com, que es un chat y no tiene dirección, así que la opción
// solo generaba la duda de si hacía falta configurarla.
//
// A diferencia del despertador (utils/agentWake.js), el backend NO se apaga: el webhook
// no gasta plata de nadie, y un agente que ya tenga una URL cargada sigue recibiendo sus
// avisos. Por eso la sección se sigue mostrando a ese agente, con su URL, su estado y el
// secret: ocultarla le dejaría una configuración viva sin pantalla donde verla ni quitarla.
//
// Para volver a ofrecerlo a todos, poner esto en `true`. Los tests se adaptan solos.
export const WEBHOOK_UI_ENABLED = false
