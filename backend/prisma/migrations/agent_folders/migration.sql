-- Carpetas de agentes (ver AgentFolder en schema.prisma y "Carpetas de agentes" en docs/claude/agentes-ia.md).
CREATE TABLE "AgentFolder" (
    "id" SERIAL NOT NULL,
    "workspaceId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "projectId" INTEGER,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentFolder_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AgentFolder_workspaceId_userId_idx" ON "AgentFolder"("workspaceId", "userId");
CREATE INDEX "AgentFolder_projectId_idx" ON "AgentFolder"("projectId");

ALTER TABLE "AgentFolder" ADD CONSTRAINT "AgentFolder_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentFolder" ADD CONSTRAINT "AgentFolder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentFolder" ADD CONSTRAINT "AgentFolder_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Un agente, una carpeta o ninguna. Borrar la carpeta lo deja en "Sin carpeta".
ALTER TABLE "McpToken" ADD COLUMN "folderId" INTEGER;
CREATE INDEX "McpToken_folderId_idx" ON "McpToken"("folderId");
ALTER TABLE "McpToken" ADD CONSTRAINT "McpToken_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "AgentFolder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Qué filas del equipo puso una carpeta. Las que ya existen quedan como cargadas a mano.
ALTER TABLE "ProjectAgent" ADD COLUMN "viaFolder" BOOLEAN NOT NULL DEFAULT false;
