-- CreateTable
CREATE TABLE "ExchangeRateMonth" (
    "id" SERIAL NOT NULL,
    "kind" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "average" DECIMAL(20,8) NOT NULL,
    "days" INTEGER NOT NULL,
    "firstDate" TEXT NOT NULL,
    "lastDate" TEXT NOT NULL,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExchangeRateMonth_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ExchangeRateMonth_kind_month_key" ON "ExchangeRateMonth"("kind", "month");
