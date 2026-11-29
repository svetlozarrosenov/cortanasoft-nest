import { Module } from '@nestjs/common';
import { EmployeeIssuesService } from './employee-issues.service';
import { CompanyEmployeeIssuesController } from './company-employee-issues.controller';
import { AcceptanceProtocolsModule } from '../acceptance-protocols/acceptance-protocols.module';

@Module({
  imports: [AcceptanceProtocolsModule],
  controllers: [CompanyEmployeeIssuesController],
  providers: [EmployeeIssuesService],
  exports: [EmployeeIssuesService],
})
export class EmployeeIssuesModule {}
