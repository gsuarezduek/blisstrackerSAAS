-- Seguimiento automático de propuestas sin respuesta (Ventas).
ALTER TABLE "Workspace" ADD COLUMN "salesProposalFollowup" JSONB NOT NULL DEFAULT '{}';

ALTER TABLE "Lead" ADD COLUMN "proposalFollowupStartedAt" TIMESTAMP(3),
ADD COLUMN "proposalRepliedAt" TIMESTAMP(3);

ALTER TABLE "LeadAction" ADD COLUMN "followupDay" INTEGER;
