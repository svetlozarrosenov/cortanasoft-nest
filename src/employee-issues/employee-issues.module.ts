import { Module } from '@nestjs/common';
import { EmployeeIssuesService } from './employee-issues.service';
import { CompanyEmployeeIssuesController } from './company-employee-issues.controller';

@Module({
  controllers: [CompanyEmployeeIssuesController],
  providers: [EmployeeIssuesService],
  exports: [EmployeeIssuesService],
})
export class EmployeeIssuesModule {}
