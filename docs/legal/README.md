# Textos legales para la verificación de Google (diciembre 2026)

Estos archivos **no se publican solos**: el texto vive en la base (`LegalDocument`) y se carga a mano desde **SuperAdmin → Legal**.

| Archivo | Dónde va |
|---|---|
| `privacy_policy_2026-11.txt` | Documento "privacy_policy". Título: **Política de Privacidad**. Reemplaza el contenido entero. |
| `terms_youtube_clause_2026-11.txt` | Documento "terms_of_service". Se **agrega** como una sección más, sin borrar el resto. |

## Cómo publicarlo

1. Esperar a que estén en producción los cambios de desconexión y retención (commit 7bb7224f y el que agrega la verificación diaria de YouTube). El texto describe ese comportamiento.
2. En SuperAdmin → Legal, pegar cada texto y guardar. Al guardar se revalida solo `/privacidad` y `/condiciones`.
3. Verificar:
   ```
   curl -s https://blisstracker.app/privacidad | grep -c "Limited Use"          # ≥ 1
   curl -s https://blisstracker.app/condiciones | grep -c "youtube.com/t/terms" # ≥ 1
   ```
   Las URLs se ven como links clickeables, también sin JavaScript (las arma `web/components/legal/LegalDocument.jsx` en el servidor).

El texto **no trae la línea "Última actualización"**: la página ya la muestra arriba, tomada de la fecha de guardado. Tampoco trae el título "POLÍTICA DE PRIVACIDAD – BLISSTRACKER", porque la página ya lo tiene.

## Qué cambió respecto del texto que propuso BT-DEV (revisado contra el código)

1. **Calendar, qué ve el equipo.** La propuesta decía que el equipo ve tus eventos como "Ocupado" salvo que elijas mostrar el detalle. Es al revés: el Google Calendar se da de alta mostrando título, ubicación y organizador (`ensureGoogleCalendar`, `showDetails: true`). Se puede cambiar a "Ocupado" desde Calendario → Mis calendarios. El texto ahora lo dice así.
2. **Calendar, qué se guarda.** La propuesta hablaba de "una copia temporal de tus eventos". Ahora detalla qué incluye la copia: título, horario, ubicación, descripción, enlace de videollamada, organizador e invitados. También dice qué se empuja a Google: título, horario, enlace, notas e invitados.
3. **Calendar, conexión caída.** Se agregó qué pasa: la copia de los eventos se borra en el momento y la conexión, a los 30 días. También qué pasa cuando alguien deja el workspace.
4. **YouTube, al desconectar.** La propuesta decía "dentro de los 7 días (en la práctica, de inmediato)". No es inmediato: el borrado queda programado para el día 6 y reconectar el mismo canal antes lo cancela. Esa fue tu decisión. El texto lo dice tal cual.
5. **YouTube, revocación desde Google.** La propuesta decía "lo detectamos como máximo cada 30 días y borramos dentro de los 30 siguientes", lo que podía sumar 60 días. La política de YouTube cuenta los 30 días desde la revocación. Para cumplirlo agregué una **verificación diaria** de la autorización (un refresco de token, sin gastar cuota de YouTube). El texto ahora dice "lo detectamos dentro del día y borramos dentro de los 30 días".
6. **YouTube, qué se guarda.** Se precisó: los 3 videos destacados de cada mes y el **enlace** a la miniatura de YouTube (ya no se copia la imagen). La copia también queda en la sección YouTube de los informes y del portal. El nombre, la descripción y la imagen del canal se leen en el momento y no se guardan.
7. **YouTube, refresco.** La propuesta decía "al menos cada 30 días". Ahora dice "al menos cada 15 días", que es lo implementado (días 1 y 15).
8. **IA (resuelve el `[CONFIRMAR]`).** Las estadísticas **agregadas** de YouTube sí llegan a la IA (Anthropic): en el análisis del informe mensual (`monthlyReport/analysis.js`) y en las recomendaciones de redes (`rrssAdvisor.service.js`). No llegan títulos de videos. Los eventos de Calendar **nunca** llegan a la IA. OpenAI se usa solo para transcribir el audio de reuniones. El texto lo dice así, y el resumen en inglés también.
9. **Uso limitado, transferencias.** La propuesta decía que no se transfieren a terceros "salvo a proveedores de infraestructura". Como las estadísticas de Google llegan a Anthropic, ahora dice "infraestructura y los proveedores de IA de la sección 5".
10. **Exportar en JSON.** La propuesta decía que se pueden "exportar los datos del workspace en JSON desde Preferencias". **Esa función no existe.** Ahora dice que se puede pedir una copia escribiendo a soporte.
11. **Revocación compartida.** Se agregó al principio de la sección 3 que todas las funciones de Google comparten un permiso por cuenta y que solo se revoca con la última conexión.
12. **Eliminar workspace.** Se agregó la ruta exacta: Preferencias → Globales.

## Lo que esto te compromete a cumplir (no es código)

- **"Nadie del equipo de BlissTracker lee tus datos de Google salvo con permiso expreso, por seguridad o por ley."** Usar *Impersonar* (SuperAdmin) en el workspace de un cliente cuenta como leer sus datos. Hacelo solo si el cliente lo pidió (por ejemplo, en un ticket de soporte) y que quede registrado por escrito.
- **Pedidos de copia y de supresión:** se responden en 10 días corridos (acceso) y 5 días hábiles (rectificación o supresión).
