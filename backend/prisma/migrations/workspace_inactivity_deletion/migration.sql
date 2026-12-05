-- Borrado automático de workspaces por inactividad (ver services/inactiveWorkspaces.service.js).

ALTER TABLE "Workspace" ADD COLUMN "inactivityDeletionExempt" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "WorkspaceDeletionRequest" ADD COLUMN "reason" TEXT NOT NULL DEFAULT 'owner';
ALTER TABLE "WorkspaceDeletionRequest" ADD COLUMN "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "WorkspaceDeletionRequest" ADD COLUMN "reminder7SentAt" TIMESTAMP(3);
ALTER TABLE "WorkspaceDeletionRequest" ADD COLUMN "reminder1SentAt" TIMESTAMP(3);
ALTER TABLE "WorkspaceDeletionRequest" ALTER COLUMN "requestedById" DROP NOT NULL;

-- Las solicitudes existentes son todas del owner: su requestedAt real es createdAt.
UPDATE "WorkspaceDeletionRequest" SET "requestedAt" = "createdAt";

-- requestedById pasa a opcional: la FK pasa de RESTRICT a SET NULL (lo que Prisma espera para una relación opcional).
ALTER TABLE "WorkspaceDeletionRequest" DROP CONSTRAINT "WorkspaceDeletionRequest_requestedById_fkey";
ALTER TABLE "WorkspaceDeletionRequest" ADD CONSTRAINT "WorkspaceDeletionRequest_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
