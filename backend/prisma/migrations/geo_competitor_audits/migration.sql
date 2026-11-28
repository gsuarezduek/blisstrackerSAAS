-- Diagnóstico GEO del sitio de un competidor (Marketing → GEO / SEO → Diagnóstico).
CREATE TABLE "GeoCompetitorAudit" (
    "id" SERIAL NOT NULL,
    "workspaceId" INTEGER NOT NULL,
    "projectId" INTEGER NOT NULL,
    "competitorName" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "score" INTEGER,
    "citability" INTEGER,
    "brandAuthority" INTEGER,
    "eeat" INTEGER,
    "technical" INTEGER,
    "schema" INTEGER,
    "platforms" INTEGER,
    "findings" TEXT NOT NULL DEFAULT '[]',
    "rawData" TEXT,
    "errorMsg" TEXT,
    "tokensUsed" INTEGER,
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GeoCompetitorAudit_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "GeoCompetitorAudit_workspaceId_idx" ON "GeoCompetitorAudit"("workspaceId");
CREATE INDEX "GeoCompetitorAudit_projectId_createdAt_idx" ON "GeoCompetitorAudit"("projectId", "createdAt");

ALTER TABLE "GeoCompetitorAudit" ADD CONSTRAINT "GeoCompetitorAudit_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GeoCompetitorAudit" ADD CONSTRAINT "GeoCompetitorAudit_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
