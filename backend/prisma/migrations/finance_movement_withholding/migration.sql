-- Retenciones de un cobro (Finanzas): lo que el cliente retuvo y pagó al
-- fisco a nuestro nombre. Cancela deuda del cliente junto con `amount`, pero
-- no entra a la cuenta.
ALTER TABLE "FinanceMovement" ADD COLUMN "withholdingAmount" DECIMAL(20,8);
