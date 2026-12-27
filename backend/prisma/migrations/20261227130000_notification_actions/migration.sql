-- Notificaciones, etapa 2: referencias para resolver un aviso desde el panel.
ALTER TABLE "Notification" ADD COLUMN "taskCommentId" INTEGER,
ADD COLUMN "vacationRequestId" INTEGER,
ADD COLUMN "benefitRequestId" INTEGER;

CREATE INDEX "Notification_taskCommentId_idx" ON "Notification"("taskCommentId");
CREATE INDEX "Notification_vacationRequestId_idx" ON "Notification"("vacationRequestId");
CREATE INDEX "Notification_benefitRequestId_idx" ON "Notification"("benefitRequestId");

ALTER TABLE "Notification" ADD CONSTRAINT "Notification_taskCommentId_fkey" FOREIGN KEY ("taskCommentId") REFERENCES "TaskComment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_vacationRequestId_fkey" FOREIGN KEY ("vacationRequestId") REFERENCES "VacationRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_benefitRequestId_fkey" FOREIGN KEY ("benefitRequestId") REFERENCES "BenefitBankRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Los avisos de solicitudes ya creados se enlazan con la suya, así también se pueden
-- resolver desde el panel y se cierran si ya estaba decidida. Se exige que coincidan la
-- persona, el workspace, el momento (el aviso se crea en el mismo request) y la fecha
-- pedida, que está en el texto. Lo que no calza queda sin enlace y abre RRHH como antes.
UPDATE "Notification" n SET "vacationRequestId" = r."id"
FROM "VacationRequest" r
WHERE n."type" = 'VACATION_REQUEST' AND n."actorId" = r."userId" AND n."workspaceId" = r."workspaceId"
  AND n."createdAt" BETWEEN r."createdAt" AND r."createdAt" + INTERVAL '30 seconds'
  AND position('del ' || r."startDate" IN n."message") > 0;

UPDATE "Notification" n SET "benefitRequestId" = r."id"
FROM "BenefitBankRequest" r
WHERE n."type" = 'BENEFIT_REQUEST' AND n."actorId" = r."userId" AND n."workspaceId" = r."workspaceId"
  AND n."createdAt" BETWEEN r."createdAt" AND r."createdAt" + INTERVAL '30 seconds'
  AND position('el ' || r."date" IN n."message") > 0;
