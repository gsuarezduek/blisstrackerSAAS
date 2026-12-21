-- Respuestas del equipo al cliente en el hilo de una pieza: el email al cliente
-- sale agrupado por un cron (services/contentClientReply.service.js). Esta
-- columna marca qué respuestas ya se avisaron; null = pendiente de avisar.
ALTER TABLE "ContentComment" ADD COLUMN "clientNotifiedAt" TIMESTAMP(3);

-- Lo que el equipo ya le escribió al cliente antes de esta migración (vía MCP)
-- se da por avisado: el primer tick del cron no debe mandar mails viejos.
UPDATE "ContentComment"
SET "clientNotifiedAt" = "createdAt"
WHERE "visibility" = 'client' AND "authorUserId" IS NOT NULL;

CREATE INDEX "ContentComment_visibility_clientNotifiedAt_idx" ON "ContentComment"("visibility", "clientNotifiedAt");
