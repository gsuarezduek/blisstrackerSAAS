-- Cobro en otra moneda que la factura (Finanzas): cuánto cancela el cobro de
-- la factura, en la moneda de la factura, con la cotización cargada a mano.
-- Null = misma moneda: cancela amount + withholdingAmount.
ALTER TABLE "FinanceMovement" ADD COLUMN "invoiceAppliedAmount" DECIMAL(20,8);
