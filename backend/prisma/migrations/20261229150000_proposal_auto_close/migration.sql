-- Cierre automático de propuestas sin respuesta (services/proposalClose.service.js).
ALTER TABLE "Lead" ADD COLUMN "proposalCloseWarnedAt" TIMESTAMP(3),
ADD COLUMN "proposalExtendedTo" TIMESTAMP(3);

-- Los valores nuevos no se usan en esta misma migración: Postgres no lo permite.
ALTER TYPE "NotificationType" ADD VALUE 'PROPOSAL_CLOSING';
ALTER TYPE "NotificationType" ADD VALUE 'PROPOSAL_CLOSED';
