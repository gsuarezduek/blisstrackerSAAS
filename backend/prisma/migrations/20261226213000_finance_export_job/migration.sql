-- Zip de facturas en segundo plano (auditoría 8.6).
ALTER TYPE "NotificationType" ADD VALUE 'FINANCE_EXPORT';

CREATE TABLE "FinanceExportJob" (
    "id" SERIAL NOT NULL,
    "workspaceId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "invoiceIds" INTEGER[],
    "status" TEXT NOT NULL DEFAULT 'pending',
    "total" INTEGER NOT NULL,
    "done" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "objectKey" TEXT,
    "fileSize" INTEGER,
    "errorMsg" TEXT,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinanceExportJob_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "FinanceExportJob_workspaceId_userId_createdAt_idx" ON "FinanceExportJob"("workspaceId", "userId", "createdAt");
CREATE INDEX "FinanceExportJob_expiresAt_idx" ON "FinanceExportJob"("expiresAt");
