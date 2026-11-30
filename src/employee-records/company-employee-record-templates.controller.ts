import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { EmployeeRecordTemplateKind } from '@prisma/client';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CompanyAccessGuard } from '../common/guards/company-access.guard';
import {
  PermissionsGuard,
  RequireEdit,
  RequireView,
} from '../common/guards/permissions.guard';
import { EmployeeRecordTemplatesService } from './employee-record-templates.service';
import {
  CreateEmployeeRecordTemplateDto,
  UpdateEmployeeRecordTemplateDto,
} from './dto';

const KINDS = Object.values(EmployeeRecordTemplateKind) as string[];

/**
 * Templates of the dossier documents. Whoever issues documents reads them;
 * writing them is part of the module's settings.
 */
@Controller('companies/:companyId/employee-records/templates')
@UseGuards(JwtAuthGuard, CompanyAccessGuard, PermissionsGuard)
export class CompanyEmployeeRecordTemplatesController {
  constructor(private readonly service: EmployeeRecordTemplatesService) {}

  @Get()
  @RequireView('employeeRecords', 'dossiers')
  findAll(
    @Param('companyId') companyId: string,
    @Query('kind') kind?: string,
    @Query('activeOnly') activeOnly?: string,
  ) {
    return this.service.findAll(companyId, {
      kind:
        kind && KINDS.includes(kind)
          ? (kind as EmployeeRecordTemplateKind)
          : undefined,
      activeOnly: activeOnly === 'true',
    });
  }

  @Post()
  @RequireEdit('employeeRecords', 'settings')
  create(
    @Param('companyId') companyId: string,
    @Body() dto: CreateEmployeeRecordTemplateDto,
  ) {
    return this.service.create(companyId, dto);
  }

  @Patch(':id')
  @RequireEdit('employeeRecords', 'settings')
  update(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Body() dto: UpdateEmployeeRecordTemplateDto,
  ) {
    return this.service.update(companyId, id, dto);
  }

  @Delete(':id')
  @RequireEdit('employeeRecords', 'settings')
  remove(@Param('companyId') companyId: string, @Param('id') id: string) {
    return this.service.remove(companyId, id);
  }
}
