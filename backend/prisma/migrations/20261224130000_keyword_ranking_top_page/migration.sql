-- La URL que rankea cada keyword trackeada (ver KeywordRanking.topPage en schema.prisma).
ALTER TABLE "KeywordRanking" ADD COLUMN "topPage" TEXT;
ALTER TABLE "KeywordRanking" ADD COLUMN "pageCount" INTEGER;
