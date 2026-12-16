-- Self-registration: trial mark on the company and the record of accepted terms.
-- Additive only; every existing company keeps isTrial = false.
ALTER TABLE "companies" ADD COLUMN "isTrial" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "companies" ADD COLUMN "trialEndsAt" TIMESTAMP(3);
ALTER TABLE "companies" ADD COLUMN "signupIndustry" TEXT;

CREATE TABLE "terms_acceptances" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "documents" TEXT[],
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "terms_acceptances_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "terms_acceptances_companyId_idx" ON "terms_acceptances"("companyId");
CREATE INDEX "terms_acceptances_userId_idx" ON "terms_acceptances"("userId");

ALTER TABLE "terms_acceptances" ADD CONSTRAINT "terms_acceptances_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "terms_acceptances" ADD CONSTRAINT "terms_acceptances_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
