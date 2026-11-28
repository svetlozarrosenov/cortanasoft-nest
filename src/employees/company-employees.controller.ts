import { Controller, Get, Post, Patch, Param, Body, Query, Res, StreamableFile, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { EmployeesService } from './employees.service';
import { CreateEmployeeDto, LeaveEmployeeDto, SetAccessLevelDto, SetManagerDto, UpdateEmployeeDto } from './dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CompanyAccessGuard } from '../common/guards/company-access.guard';
import { PermissionsGuard, RequireCreate, RequireEdit, RequireView } from '../common/guards/permissions.guard';
import { AttendanceService } from '../attendance/attendance.service';
import { ExportService } from '../common/export/export.service';
import type { ExportFormat } from '../common/export/export.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';

@Controller('companies/:companyId/employees')
@UseGuards(JwtAuthGuard, CompanyAccessGuard)
export class CompanyEmployeesController {
  constructor(
    private readonly employeesService: EmployeesService,
    private readonly exportService: ExportService,
  ) {}

  @Get()
  findAll(
    @Param('companyId') companyId: string,
    @CurrentUser() user: { id: string },
  ) {
    return this.employeesService.findAll(companyId, user.id);
  }

  @Get('export')
  async export(
    @Param('companyId') companyId: string,
    @Query('format') format: ExportFormat = 'xlsx',
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.employeesService.findAll(companyId);
    const data = (result as any).data || result;
    const columns = [
      { header: 'First Name', key: 'firstName', width: 20 },
      { header: 'Middle Name', key: 'middleName', width: 20 },
      { header: 'Last Name', key: 'lastName', width: 20 },
      { header: 'Phone', key: 'phone', width: 18 },
      { header: 'Work Email', key: 'workEmail', width: 25 },
      { header: 'Login Email', key: 'email', width: 25 },
      { header: 'Hire Date', key: 'hireDate', width: 14 },
      { header: 'Left At', key: 'leftAt', width: 14 },
      { header: 'Role', key: 'role.name', width: 20 },
      { header: 'Active', key: 'isActive', width: 10 },
    ];
    const buffer = await this.exportService.generateFile(columns, data, format, 'Employees');
    const ext = format === 'csv' ? 'csv' : 'xlsx';
    res.set({
      'Content-Type': format === 'csv' ? 'text/csv' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="employees-${new Date().toISOString().slice(0, 10)}.${ext}"`,
    });
    return new StreamableFile(buffer);
  }

  // Upcoming birthdays and work anniversaries — before ':id'
  @Get('celebrations')
  @UseGuards(PermissionsGuard)
  @RequireView('hr', 'celebrations')
  celebrations(
    @Param('companyId') companyId: string,
    @Query('today') today?: string,
    @Query('days') days?: string,
  ) {
    const todayKey = /^\d{4}-\d{2}-\d{2}$/.test(today ?? '')
      ? today!
      : AttendanceService.todayKey();
    // 30 days by default, a year at most
    const span = Math.min(365, Math.max(1, parseInt(days ?? '', 10) || 30));
    return this.employeesService.celebrations(companyId, todayKey, span);
  }

  @Get('org-chart')
  @UseGuards(PermissionsGuard)
  @RequireView('hr', 'orgChart')
  orgChart(
    @Param('companyId') companyId: string,
    @CurrentUser() user: { id: string },
  ) {
    return this.employeesService.orgChart(companyId, user.id);
  }

  // Who reports to whom is changed on the chart itself (hr.orgChart edit)
  @Patch(':id/manager')
  @UseGuards(PermissionsGuard)
  @RequireEdit('hr', 'orgChart')
  setManager(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Body() body: SetManagerDto,
    @CurrentUser() user: { id: string },
  ) {
    return this.employeesService.setManager(
      companyId,
      id,
      body.managerId,
      user.id,
    );
  }

  // Whose data a person sees (hr.accessLevels edit) — never one's own
  @Patch(':id/access-level')
  @UseGuards(PermissionsGuard)
  @RequireEdit('hr', 'accessLevels')
  setAccessLevel(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Body() body: SetAccessLevelDto,
    @CurrentUser() user: { id: string },
  ) {
    return this.employeesService.setAccessLevel(
      companyId,
      id,
      body.hrScope,
      user.id,
    );
  }

  // What one person can reach — drawn on the org chart as their own menu
  @Get(':id/access')
  @UseGuards(PermissionsGuard)
  @RequireView('hr', 'accessLevels')
  accessOf(@Param('companyId') companyId: string, @Param('id') id: string) {
    return this.employeesService.accessOf(companyId, id);
  }

  @Get(':id')
  findOne(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
  ) {
    return this.employeesService.findOne(companyId, id, user.id);
  }

  // Служител без достъп — виж EmployeesService.create. loginEnabled и паролата
  // се определят на сървъра, нищо от това не се приема от клиента.
  @Post()
  @UseGuards(PermissionsGuard)
  @RequireCreate('hr', 'employees')
  create(@Param('companyId') companyId: string, @Body() body: CreateEmployeeDto) {
    return this.employeesService.create(companyId, body);
  }

  @Post(':id/leave')
  @UseGuards(PermissionsGuard)
  @RequireEdit('hr', 'employees')
  leave(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Body() body: LeaveEmployeeDto,
    @CurrentUser() user: { id: string },
  ) {
    return this.employeesService.leave(companyId, id, body, user.id);
  }

  @Post(':id/return')
  @UseGuards(PermissionsGuard)
  @RequireEdit('hr', 'employees')
  returnToWork(@Param('companyId') companyId: string, @Param('id') id: string) {
    return this.employeesService.returnToWork(companyId, id);
  }

  @Patch(':id')
  @UseGuards(PermissionsGuard)
  @RequireEdit('hr', 'employees')
  update(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Body() body: UpdateEmployeeDto,
  ) {
    return this.employeesService.update(companyId, id, body);
  }
}
