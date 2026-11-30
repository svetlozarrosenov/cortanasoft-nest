import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CompanyAccessGuard } from '../common/guards/company-access.guard';
import {
  PermissionsGuard,
  RequireView,
} from '../common/guards/permissions.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { MyDossierService } from './my-dossier.service';
import { EmployeeConsentsService } from './employee-consents.service';
import { EmployeeRecordRecipientsService } from './employee-record-recipients.service';
import { EmployeeSubmissionsService } from './employee-submissions.service';
import { DossierCopyRequestsService } from './dossier-copy-requests.service';
import { EmployeeDocumentFilesService } from './employee-document-files.service';
import { EmployeeRecordTemplatesService } from './employee-record-templates.service';
import { EmployeeProfileService } from './employee-profile.service';
import {
  CreateCopyRequestDto,
  CreateEmployeeSubmissionDto,
  DeclineDocumentDto,
  RecordConsentDto,
} from './dto';

/**
 * „Моето досие" — self-service достъп на служителя до собственото му трудово
 * досие (чл. 14 от наредбата). Достъпът се дава през ролята (страница
 * employeeRecords.myDossier, view) — като всеки друг модул. Собствеността
 * се проверява в service слоя (userId от JWT), тенантът — от CompanyAccessGuard.
 */
@Controller('companies/:companyId/my-dossier')
@UseGuards(JwtAuthGuard, CompanyAccessGuard, PermissionsGuard)
export class MyDossierController {
  constructor(
    private readonly dossier: MyDossierService,
    private readonly consents: EmployeeConsentsService,
    private readonly recipients: EmployeeRecordRecipientsService,
    private readonly submissions: EmployeeSubmissionsService,
    private readonly copyRequests: DossierCopyRequestsService,
    private readonly files: EmployeeDocumentFilesService,
    private readonly templates: EmployeeRecordTemplatesService,
    private readonly profiles: EmployeeProfileService,
  ) {}

  @Get()
  @RequireView('employeeRecords', 'myDossier')
  overview(@Param('companyId') companyId: string, @CurrentUser() user: any) {
    return this.dossier.overview(companyId, user.id);
  }

  @Get('files/:id/file')
  @RequireView('employeeRecords', 'myDossier')
  async file(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Res() res: Response,
  ) {
    const { stream, contentType, fileName } = await this.dossier.fileStream(
      companyId,
      id,
      user.id,
    );
    res.set({
      'Content-Type': contentType,
      'Content-Disposition': `inline; filename="${encodeURIComponent(fileName)}"`,
    });
    stream.pipe(res);
  }

  // ===== Съгласие (чл. 4) =====

  @Get('consent')
  @RequireView('employeeRecords', 'myDossier')
  async consent(
    @Param('companyId') companyId: string,
    @CurrentUser() user: any,
  ) {
    const [current, history] = await Promise.all([
      this.consents.current(companyId, user.id),
      this.consents.history(companyId, user.id),
    ]);
    return { ...current, history: history.data };
  }

  @Post('consent')
  @RequireView('employeeRecords', 'myDossier')
  recordConsent(
    @Param('companyId') companyId: string,
    @CurrentUser() user: any,
    @Body() dto: RecordConsentDto,
  ) {
    return this.consents.record(companyId, user.id, user.id, {
      action: dto.action,
      method: dto.method ?? 'през приложението (Моето досие)',
      note: dto.note,
    });
  }

  // ===== The employee's answer to a document issued to them =====

  /** Opened it: recorded the first time only */
  @Post('open/:entityType/:id')
  @RequireView('employeeRecords', 'myDossier')
  open(
    @Param('companyId') companyId: string,
    @Param('entityType') entityType: string,
    @Param('id') id: string,
    @CurrentUser() user: any,
  ) {
    return this.recipients.open(companyId, entityType, id, user.id);
  }

  /** "I have read this", or a signature when the document asks for one */
  @Post('confirm/:entityType/:id')
  @RequireView('employeeRecords', 'myDossier')
  confirm(
    @Param('companyId') companyId: string,
    @Param('entityType') entityType: string,
    @Param('id') id: string,
    @CurrentUser() user: any,
  ) {
    return this.recipients.confirm(companyId, entityType, id, {
      id: user.id,
      email: user.email,
    });
  }

  @Post('decline/:entityType/:id')
  @RequireView('employeeRecords', 'myDossier')
  decline(
    @Param('companyId') companyId: string,
    @Param('entityType') entityType: string,
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: DeclineDocumentDto,
  ) {
    return this.recipients.decline(
      companyId,
      entityType,
      id,
      { id: user.id, email: user.email },
      dto.reason,
    );
  }

  // ===== Входящи документи (чл. 9) =====

  @Get('submissions')
  @RequireView('employeeRecords', 'myDossier')
  mySubmissions(
    @Param('companyId') companyId: string,
    @CurrentUser() user: any,
  ) {
    return this.submissions.findMine(companyId, user.id);
  }

  /**
   * The ready-made forms an employee can submit, with their own personal
   * data to fill them in.
   */
  @Get('submission-templates')
  @RequireView('employeeRecords', 'myDossier')
  async submissionTemplates(
    @Param('companyId') companyId: string,
    @CurrentUser() user: any,
  ) {
    const [templates, profile] = await Promise.all([
      this.templates.findAll(companyId, {
        kind: 'SUBMISSION',
        activeOnly: true,
      }),
      this.profiles.get(companyId, user.id).catch(() => null),
    ]);
    return { templates, profile };
  }

  @Post('submissions')
  @RequireView('employeeRecords', 'myDossier')
  createSubmission(
    @Param('companyId') companyId: string,
    @CurrentUser() user: any,
    @Body() dto: CreateEmployeeSubmissionDto,
  ) {
    return this.submissions.create(companyId, user.id, dto);
  }

  @Post('submissions/:id/files')
  @RequireView('employeeRecords', 'myDossier')
  @UseInterceptors(FileInterceptor('file'))
  async uploadSubmissionFile(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @CurrentUser() user: any,
    @UploadedFile() file: Express.Multer.File,
  ) {
    await this.submissions.assertOwn(companyId, id, user.id);
    return this.files.upload(
      companyId,
      user.id,
      'employeeSubmission',
      id,
      file,
      'ATTACHMENT',
    );
  }

  // ===== Заявки за преписи (чл. 5) =====

  @Get('copy-requests')
  @RequireView('employeeRecords', 'myDossier')
  myCopyRequests(
    @Param('companyId') companyId: string,
    @CurrentUser() user: any,
  ) {
    return this.copyRequests.findMine(companyId, user.id);
  }

  @Post('copy-requests')
  @RequireView('employeeRecords', 'myDossier')
  createCopyRequest(
    @Param('companyId') companyId: string,
    @CurrentUser() user: any,
    @Body() dto: CreateCopyRequestDto,
  ) {
    return this.copyRequests.create(companyId, user.id, dto);
  }
}
