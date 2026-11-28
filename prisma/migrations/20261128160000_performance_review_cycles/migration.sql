-- Performance reviews are rebuilt around cycles: HR launches a cycle for many
-- people, each gets one review (self-assessment, manager assessment, sharing,
-- acknowledgement). The old one-form-per-employee tables were never used by
-- any company; the guard below stops the migration if that is ever not true.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "performance_reviews") THEN
    RAISE EXCEPTION 'performance_reviews is not empty - migrate the data before applying this migration';
  END IF;
END $$;

-- CreateEnum
CREATE TYPE "ReviewCycleStatus" AS ENUM ('DRAFT', 'ACTIVE', 'CLOSED');

-- DropForeignKey
ALTER TABLE "performance_review_items" DROP CONSTRAINT "performance_review_items_reviewId_fkey";

-- DropIndex
DROP INDEX "performance_reviews_companyId_status_idx";

-- DropIndex
DROP INDEX "performance_reviews_companyId_userId_periodStart_periodEnd__key";

-- AlterTable
ALTER TABLE "performance_reviews" DROP COLUMN "achievements",
DROP COLUMN "areasToImprove",
DROP COLUMN "completedAt",
DROP COLUMN "developmentPlan",
DROP COLUMN "employeeComments",
DROP COLUMN "managerComments",
DROP COLUMN "nextPeriodGoals",
DROP COLUMN "overallRating",
DROP COLUMN "overallScore",
DROP COLUMN "periodEnd",
DROP COLUMN "periodStart",
DROP COLUMN "reviewDate",
DROP COLUMN "status",
DROP COLUMN "title",
DROP COLUMN "type",
ADD COLUMN     "acknowledgedAt" TIMESTAMP(3),
ADD COLUMN     "cycleId" TEXT NOT NULL,
ADD COLUMN     "employeeComment" TEXT,
ADD COLUMN     "finalRating" INTEGER,
ADD COLUMN     "managerAnswers" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "managerSubmittedAt" TIMESTAMP(3),
ADD COLUMN     "privateNote" TEXT,
ADD COLUMN     "selfAnswers" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "selfRating" INTEGER,
ADD COLUMN     "selfSubmittedAt" TIMESTAMP(3),
ADD COLUMN     "sharedAt" TIMESTAMP(3);

-- DropTable
DROP TABLE "performance_review_items";

-- DropEnum
DROP TYPE "PerformanceItemType";

-- DropEnum
DROP TYPE "PerformanceRating";

-- DropEnum
DROP TYPE "PerformanceReviewStatus";

-- DropEnum
DROP TYPE "PerformanceReviewType";

-- CreateTable
CREATE TABLE "review_templates" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "questions" JSONB NOT NULL,
    "scale" JSONB NOT NULL,
    "companyId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "review_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_cycles" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "ReviewCycleStatus" NOT NULL DEFAULT 'DRAFT',
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "selfDueAt" DATE,
    "managerDueAt" DATE,
    "includeSelf" BOOLEAN NOT NULL DEFAULT true,
    "useRating" BOOLEAN NOT NULL DEFAULT true,
    "requireAck" BOOLEAN NOT NULL DEFAULT true,
    "questions" JSONB NOT NULL,
    "scale" JSONB NOT NULL,
    "companyId" TEXT NOT NULL,
    "createdById" TEXT,
    "launchedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "review_cycles_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "review_templates_companyId_idx" ON "review_templates"("companyId");

-- CreateIndex
CREATE INDEX "review_cycles_companyId_status_idx" ON "review_cycles"("companyId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "performance_reviews_cycleId_userId_key" ON "performance_reviews"("cycleId", "userId");

-- AddForeignKey
ALTER TABLE "review_templates" ADD CONSTRAINT "review_templates_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_cycles" ADD CONSTRAINT "review_cycles_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "performance_reviews" ADD CONSTRAINT "performance_reviews_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "review_cycles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

