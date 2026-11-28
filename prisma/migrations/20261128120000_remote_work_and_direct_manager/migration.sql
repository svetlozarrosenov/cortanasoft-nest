-- "Work from home" as an absence type: a paid working day, never touches the leave balance.
ALTER TYPE "LeaveType" ADD VALUE 'REMOTE';

-- Direct manager of an employee inside the company (org chart). Optional, empty for everyone.
ALTER TABLE "user_companies" ADD COLUMN "managerId" TEXT;
CREATE INDEX "user_companies_managerId_idx" ON "user_companies"("managerId");
ALTER TABLE "user_companies" ADD CONSTRAINT "user_companies_managerId_fkey" FOREIGN KEY ("managerId") REFERENCES "user_companies"("id") ON DELETE SET NULL ON UPDATE CASCADE;
