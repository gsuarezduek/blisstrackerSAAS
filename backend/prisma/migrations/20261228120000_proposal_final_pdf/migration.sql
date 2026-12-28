-- PDF final de una propuesta de Ventas, cargado a mano.
ALTER TABLE "Proposal" ADD COLUMN "pdfKey" TEXT,
ADD COLUMN "pdfName" TEXT,
ADD COLUMN "pdfSize" INTEGER,
ADD COLUMN "pdfUploadedAt" TIMESTAMP(3),
ADD COLUMN "pdfUploadedById" INTEGER;

ALTER TABLE "Proposal" ADD CONSTRAINT "Proposal_pdfUploadedById_fkey" FOREIGN KEY ("pdfUploadedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
