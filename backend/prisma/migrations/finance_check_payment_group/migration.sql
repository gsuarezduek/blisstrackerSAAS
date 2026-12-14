-- Un pago entregado en varios cheques: los cheques cargados juntos comparten este id.
ALTER TABLE "FinanceCheck" ADD COLUMN "paymentGroup" TEXT;

CREATE INDEX "FinanceCheck_workspaceId_paymentGroup_idx" ON "FinanceCheck"("workspaceId", "paymentGroup");
