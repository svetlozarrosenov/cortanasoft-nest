-- A hand-over protocol can belong to an equipment assignment (as it can to a
-- sale or a service order). Purely additive.
ALTER TABLE "acceptance_protocols" ADD COLUMN "employeeIssueId" TEXT;
CREATE INDEX "acceptance_protocols_employeeIssueId_idx" ON "acceptance_protocols"("employeeIssueId");
ALTER TABLE "acceptance_protocols" ADD CONSTRAINT "acceptance_protocols_employeeIssueId_fkey" FOREIGN KEY ("employeeIssueId") REFERENCES "employee_issues"("id") ON DELETE SET NULL ON UPDATE CASCADE;
