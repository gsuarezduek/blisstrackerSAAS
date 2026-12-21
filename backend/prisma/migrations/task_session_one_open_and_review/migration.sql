-- Sesiones de trabajo (TaskSession): reglas de la Fase 5 de la auditoría.

-- 1) Una sola sesión abierta por tarea. Si en datos viejos había más de una,
--    cada una se cierra donde empezó la siguiente abierta (nunca antes de su
--    propio inicio), así el índice de abajo no falla en el deploy.
UPDATE "TaskSession" s
SET "endedAt" = GREATEST(s."startedAt", (
  SELECT MIN(o."startedAt") FROM "TaskSession" o
  WHERE o."taskId" = s."taskId" AND o."endedAt" IS NULL AND o."id" > s."id"
))
WHERE s."endedAt" IS NULL AND EXISTS (
  SELECT 1 FROM "TaskSession" o
  WHERE o."taskId" = s."taskId" AND o."endedAt" IS NULL AND o."id" > s."id"
);

CREATE UNIQUE INDEX "one_open_session_per_task"
ON "TaskSession"("taskId")
WHERE "endedAt" IS NULL;

-- 2) Aviso de sesión que quedó corriendo: `autoClosed` = la cerró el sistema
--    (el cron de medianoche), no la persona; `reviewedAt` = la persona ya dijo
--    cuánto trabajó (o que estuvo bien), y desde ahí la sesión no lleva tope.
ALTER TABLE "TaskSession" ADD COLUMN "autoClosed" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "TaskSession" ADD COLUMN "reviewedAt" TIMESTAMP(3);
