-- Aviso en la campana cuando un agente (MCP) lanza o programa una campaña de
-- Mailing: lanzar dejó de ser solo de una persona, y el equipo del proyecto y el
-- dueño del agente se enteran por acá. Ver services/mailing/agentLaunchNotify.js.

-- El ADD VALUE va solo: en Postgres un valor de enum recién agregado no puede
-- usarse en la misma transacción.
ALTER TYPE "NotificationType" ADD VALUE 'MAILING_LAUNCHED';
