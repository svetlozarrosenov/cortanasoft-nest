import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Res,
  StreamableFile,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
  Request,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CompanyAccessGuard } from '../common/guards/company-access.guard';
import {
  PermissionsGuard,
  RequireView,
  RequireCreate,
  RequireEdit,
  RequireDelete,
  RequireAnyPermission,
} from '../common/guards/permissions.guard';
import { LeavesService } from './leaves.service';
import { HrScopeGuard, Scope } from '../common/hr-scope/hr-scope.guard';
import type { HrScope } from '../common/hr-scope/hr-scope.service';
import {
  CreateLeaveDto,
  UpdateLeaveDto,
  QueryLeavesDto,
  RejectLeaveDto,
  AdjustBalanceDto,
} from './dto';
import { ExportService } from '../common/export/export.service';
import type { ExportFormat } from '../common/export/export.service';

@Controller('companies/:companyId/leaves')
@UseGuards(JwtAuthGuard, CompanyAccessGuard, PermissionsGuard, HrScopeGuard)
export class CompanyLeavesController {
  constructor(
    private leavesService: LeavesService,
    private readonly exportService: ExportService,
  ) {}

  // Create a new leave request
  @Post()
  @RequireCreate('hr', 'leaves')
  async create(
    @Param('companyId') companyId: string,
    @Body() dto: CreateLeaveDto,
    @Request() req: any,
    @Scope() scope: HrScope,
  ) {
    return this.leavesService.create(companyId, req.user.id, dto, scope);
  }

  // Get all leaves
  @Get()
  @RequireView('hr', 'leaves')
  async findAll(
    @Param('companyId') companyId: string,
    @Query() query: QueryLeavesDto,
    @Request() req: any,
    @Scope() scope: HrScope,
  ) {
    const viewer = await this.leavesService.buildViewer(companyId, req.user.id);
    return this.leavesService.findAll(companyId, query, viewer, scope);
  }

  // Get summary stats
  @Get('summary')
  @RequireView('hr', 'leaves')
  async getSummary(
    @Param('companyId') companyId: string,
    @Scope() scope: HrScope,
  ) {
    return this.leavesService.getSummary(companyId, scope);
  }

  @Get('export')
  @RequireView('hr', 'leaves')
  async export(
    @Param('companyId') companyId: string,
    @Query() query: QueryLeavesDto,
    @Query('format') format: ExportFormat = 'xlsx',
    @Res({ passthrough: true }) res: Response,
    @Request() req: any,
    @Scope() scope: HrScope,
  ) {
    const viewer = await this.leavesService.buildViewer(companyId, req.user.id);
    const { data } = await this.leavesService.findAll(
      companyId,
      { ...query, page: 1, limit: 100000 } as any,
      viewer,
      scope,
    );

    const columns = [
      { header: 'First Name', key: 'user.firstName', width: 20 },
      { header: 'Last Name', key: 'user.lastName', width: 20 },
      { header: 'Type', key: 'type', width: 12 },
      { header: 'Start Date', key: 'startDate', width: 15 },
      { header: 'End Date', key: 'endDate', width: 15 },
      { header: 'Days', key: 'days', width: 10 },
      { header: 'Status', key: 'status', width: 12 },
      { header: 'Reason', key: 'reason', width: 30 },
    ];
    const buffer = await this.exportService.generateFile(
      columns,
      data,
      format,
      'Leaves',
    );
    const ext = format === 'csv' ? 'csv' : 'xlsx';
    res.set({
      'Content-Type':
        format === 'csv'
          ? 'text/csv'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="leaves-${new Date().toISOString().slice(0, 10)}.${ext}"`,
    });
    return new StreamableFile(buffer);
  }

  // Качване на придружаващ документ (връща R2 ключ + име, които се подават при създаване)
  @Post('upload-document')
  @RequireCreate('hr', 'leaves')
  @UseInterceptors(FileInterceptor('file'))
  async uploadDocument(
    @Param('companyId') companyId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) {
      throw new BadRequestException('Не е предоставен файл');
    }
    return this.leavesService.uploadDocument(companyId, file);
  }

  // Get my leaves - users can always view their own leaves
  @Get('my')
  async getMyLeaves(
    @Param('companyId') companyId: string,
    @Query() query: QueryLeavesDto,
    @Request() req: any,
  ) {
    return this.leavesService.getMyLeaves(companyId, req.user.id, query);
  }

  // Get my balance - users can always view their own balance
  @Get('my/balance')
  async getMyBalance(
    @Param('companyId') companyId: string,
    @Query('year') year: string,
    @Request() req: any,
  ) {
    return this.leavesService.getBalance(
      companyId,
      req.user.id,
      year ? parseInt(year) : undefined,
    );
  }

  // Кой отсъства в периода — всеки служител може да види колегите си (без вид)
  @Get('who-is-out')
  async whoIsOut(
    @Param('companyId') companyId: string,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
    @Query('excludeUserId') excludeUserId: string | undefined,
    @Request() req: any,
  ) {
    if (!startDate || !endDate) {
      throw new BadRequestException('startDate и endDate са задължителни');
    }
    const viewer = await this.leavesService.buildViewer(companyId, req.user.id);
    return this.leavesService.findWhoIsOut(
      companyId,
      startDate,
      endDate,
      viewer,
      excludeUserId,
    );
  }

  // Get balance for a user (requires view permission)
  @Get('balance/:userId')
  @RequireView('hr', 'leaves')
  async getBalance(
    @Param('companyId') companyId: string,
    @Param('userId') userId: string,
    @Query('year') year: string,
  ) {
    return this.leavesService.getBalance(
      companyId,
      userId,
      year ? parseInt(year) : undefined,
    );
  }

  // Adjust a user's balance for a year (carryover / quota override)
  @Patch('balance/:userId')
  @RequireEdit('hr', 'leaves')
  async adjustBalance(
    @Param('companyId') companyId: string,
    @Param('userId') userId: string,
    @Query('year') year: string,
    @Body() dto: AdjustBalanceDto,
  ) {
    return this.leavesService.adjustBalance(
      companyId,
      userId,
      year ? parseInt(year) : new Date().getFullYear(),
      dto,
    );
  }

  // Get one leave
  @Get(':id')
  @RequireView('hr', 'leaves')
  async findOne(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Request() req: any,
    @Scope() scope: HrScope,
  ) {
    const viewer = await this.leavesService.buildViewer(companyId, req.user.id);
    return this.leavesService.findOne(companyId, id, viewer, scope);
  }

  // Сваляне/преглед на прикачения документ
  @Get(':id/document')
  @RequireView('hr', 'leaves')
  async getDocument(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
    @Request() req: any,
    @Scope() scope: HrScope,
  ) {
    const viewer = await this.leavesService.buildViewer(companyId, req.user.id);
    const { stream, contentType, fileName } =
      await this.leavesService.getDocument(companyId, id, viewer, scope);
    res.set({
      'Content-Type': contentType,
      'Content-Disposition': `inline; filename="${encodeURIComponent(fileName)}"`,
    });
    return new StreamableFile(stream);
  }

  // Update a pending request: the owner needs only the right to request
  // (create); editing someone else's is checked in the service (hr.leaves edit)
  @Patch(':id')
  @RequireAnyPermission(
    { module: 'hr', page: 'leaves', action: 'create' },
    { module: 'hr', page: 'leaves', action: 'edit' },
  )
  async update(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Body() dto: UpdateLeaveDto,
    @Request() req: any,
    @Scope() scope: HrScope,
  ) {
    return this.leavesService.update(companyId, id, req.user.id, dto, scope);
  }

  // Approve a leave request
  @Post(':id/approve')
  @RequireEdit('hr', 'leaves')
  async approve(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Request() req: any,
    @Scope() scope: HrScope,
  ) {
    return this.leavesService.approve(companyId, id, req.user.id, scope);
  }

  // Reject a leave request
  @Post(':id/reject')
  @RequireEdit('hr', 'leaves')
  async reject(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Body() dto: RejectLeaveDto,
    @Request() req: any,
    @Scope() scope: HrScope,
  ) {
    return this.leavesService.reject(companyId, id, req.user.id, dto, scope);
  }

  // Анулиране — всеки може да оттегли своя молба (правилата са в сървиса);
  // чужди анулира само HR/мениджър
  @Post(':id/cancel')
  async cancel(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Request() req: any,
    @Scope() scope: HrScope,
  ) {
    const viewer = await this.leavesService.buildViewer(companyId, req.user.id);
    return this.leavesService.cancel(companyId, id, viewer, scope);
  }

  // Delete a leave request
  @Delete(':id')
  @RequireDelete('hr', 'leaves')
  async remove(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Request() req: any,
  ) {
    return this.leavesService.remove(companyId, id, req.user.id);
  }
}
