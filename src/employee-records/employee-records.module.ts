import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { UploadsModule } from '../uploads/uploads.module';
import { EmployeeRecordNumberingService } from './employee-record-numbering.service';
import { EmployeeProfileService } from './employee-profile.service';
import { CompanyEmployeeProfilesController } from './company-employee-profiles.controller';
import { EmploymentContractsService } from './employment-contracts.service';
import { EmploymentAnnexesService } from './employment-annexes.service';
import { EmploymentOrdersService } from './employment-orders.service';
import { JobDescriptionsService } from './job-descriptions.service';
import { TerminationsService } from './terminations.service';
import { EmployeeDocumentsService } from './employee-documents.service';
import { EmployeeDocumentFilesService } from './employee-document-files.service';
import { EmployeeRecordRecipientsService } from './employee-record-recipients.service';
import { EmployeeRecordDocumentsService } from './employee-record-documents.service';
import { CompanyEmploymentContractsController } from './company-employment-contracts.controller';
import { CompanyEmploymentAnnexesController } from './company-employment-annexes.controller';
import { CompanyEmploymentOrdersController } from './company-employment-orders.controller';
import { CompanyJobDescriptionsController } from './company-job-descriptions.controller';
import { CompanyTerminationsController } from './company-terminations.controller';
import { CompanyEmployeeDocumentsController } from './company-employee-documents.controller';
import { CompanyEmployeeDocumentFilesController } from './company-employee-document-files.controller';
import { CompanyEmployeeRecordDocumentsController } from './company-employee-record-documents.controller';
import { CompanyEmployeeRecordsComplianceController } from './company-employee-records-compliance.controller';
import { MyDossierController } from './my-dossier.controller';
import { MyDossierService } from './my-dossier.service';
import { EmployeeRecordAuditService } from './employee-record-audit.service';
import { EmployeeConsentsService } from './employee-consents.service';
import { EmployeeRecordsSettingsService } from './employee-records-settings.service';
import { EmployeeSubmissionsService } from './employee-submissions.service';
import { DossierCopyRequestsService } from './dossier-copy-requests.service';
import { EmployeeRecordTemplatesService } from './employee-record-templates.service';
import { CompanyEmployeeRecordTemplatesController } from './company-employee-record-templates.controller';

@Module({
  imports: [PrismaModule, UploadsModule],
  controllers: [
    CompanyEmploymentContractsController,
    CompanyEmploymentAnnexesController,
    CompanyEmploymentOrdersController,
    CompanyJobDescriptionsController,
    CompanyTerminationsController,
    CompanyEmployeeDocumentsController,
    CompanyEmployeeDocumentFilesController,
    // Специфичните пътища (consents/settings/audit/...) са преди генеричния
    // :entityType/:entityId контролер, за да не се прихващат от него.
    CompanyEmployeeRecordsComplianceController,
    CompanyEmployeeRecordTemplatesController,
    CompanyEmployeeRecordDocumentsController,
    CompanyEmployeeProfilesController,
    MyDossierController,
  ],
  providers: [
    EmployeeRecordNumberingService,
    EmploymentContractsService,
    EmploymentAnnexesService,
    EmploymentOrdersService,
    JobDescriptionsService,
    TerminationsService,
    EmployeeDocumentsService,
    EmployeeDocumentFilesService,
    EmployeeRecordRecipientsService,
    EmployeeRecordDocumentsService,
    EmployeeProfileService,
    EmployeeRecordAuditService,
    EmployeeConsentsService,
    EmployeeRecordsSettingsService,
    EmployeeSubmissionsService,
    DossierCopyRequestsService,
    EmployeeRecordTemplatesService,
    MyDossierService,
  ],
  exports: [
    EmploymentContractsService,
    EmploymentAnnexesService,
    EmploymentOrdersService,
    JobDescriptionsService,
    TerminationsService,
    EmployeeDocumentsService,
    EmployeeDocumentFilesService,
  ],
})
export class EmployeeRecordsModule {}
