-- Agentes compartibles con el equipo (ver "Agentes compartidos" en docs/claude/agentes-ia.md).
ALTER TABLE "McpToken" ADD COLUMN "shareable" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "McpToken" ADD COLUMN "shareUrl" TEXT;
