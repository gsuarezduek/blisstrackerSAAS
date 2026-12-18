-- Avisos de vencimiento: el resumen diario (services/taskDueDigest.service.js) y el
-- cambio de vencimiento de una tarea delegada (lib/taskDueDate.js).
-- Los ADD VALUE van solos: en Postgres un valor de enum recién agregado no puede
-- usarse en la misma transacción.
ALTER TYPE "NotificationType" ADD VALUE 'TASK_DUE';
ALTER TYPE "NotificationType" ADD VALUE 'TASK_DUE_CHANGED';
