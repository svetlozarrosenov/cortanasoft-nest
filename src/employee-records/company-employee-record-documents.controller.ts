import { Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CompanyAccessGuard } from '../common/guards/company-access.guard';
import {
  PermissionsGuard,
  RequireEdit,
  RequireView,
} from '../common/guards/permissions.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { EmployeeRecordDocumentsService } from './employee-record-documents.service';
import { EmployeeRecordRecipientsService } from './employee-record-recipients.service';
import { QueryDocumentsDto } from './dto';

/**
 * What is common to every kind of document in the dossiers: the list of all
 * issued documents and HR marking a hand-over on
 * paper. The employee's own actions are under /my-dossier.
 */
@Controller('companies/:companyId/employee-records')
@UseGuards(JwtAuthGuard, CompanyAccessGuard, PermissionsGuard)
export class CompanyEmployeeRecordDocumentsController {
  constructor(
    private readonly documents: EmployeeRecordDocumentsService,
    private readonly recipients: EmployeeRecordRecipientsService,
  ) {}

  @Get('documents')
  @RequireView('employeeRecords', 'dossiers')
  findAll(
    @Param('companyId') companyId: string,
    @Query() query: QueryDocumentsDto,
  ) {
    return this.documents.findAll(companyId, query);
  }

  /** People who left the company but whose dossiers are kept here */
  @Get('former-people')
  @RequireView('employeeRecords', 'dossiers')
  formerPeople(@Param('companyId') companyId: string) {
    return this.documents.formerPeople(companyId);
  }

  /** HR marks one recipient as served on paper */
  @Post(':entityType/:entityId/recipients/:userId/confirm')
  @RequireEdit('employeeRecords', 'dossiers')
  confirmOnPaper(
    @Param('companyId') companyId: string,
    @Param('entityType') entityType: string,
    @Param('entityId') entityId: string,
    @Param('userId') userId: string,
    @CurrentUser() user: any,
  ) {
    return this.recipients.confirmOnPaper(
      companyId,
      entityType,
      entityId,
      userId,
      {
        id: user.id,
        email: user.email,
      },
    );
  }
}
