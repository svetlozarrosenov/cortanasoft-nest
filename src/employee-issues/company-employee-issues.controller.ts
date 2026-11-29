import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  UseGuards,
  Query,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { EmployeeIssuesService } from './employee-issues.service';
import {
  CreateEmployeeIssueDto,
  QueryEmployeeIssueItemsDto,
  ReturnEmployeeIssueDto,
} from './dto';
import { CreateAcceptanceProtocolDto } from '../acceptance-protocols/dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CompanyAccessGuard } from '../common/guards/company-access.guard';
import {
  PermissionsGuard,
  RequireView,
  RequireCreate,
  RequireEdit,
  RequireDelete,
  RequireAnyPermission,
  RequirePermissions,
} from '../common/guards/permissions.guard';
import { HrScopeGuard, Scope } from '../common/hr-scope/hr-scope.guard';
import type { HrScope } from '../common/hr-scope/hr-scope.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';

// Assigned equipment. Everything sits behind warehouse.employeeIssues — a role
// without it sees nothing. The employee's access level narrows it to their people.
@Controller('companies/:companyId/employee-issues')
@UseGuards(JwtAuthGuard, CompanyAccessGuard, PermissionsGuard, HrScopeGuard)
export class CompanyEmployeeIssuesController {
  constructor(private readonly service: EmployeeIssuesService) {}

  @Post()
  @RequireCreate('warehouse', 'employeeIssues')
  create(
    @Param('companyId') companyId: string,
    @CurrentUser() user: { id: string },
    @Body() dto: CreateEmployeeIssueDto,
    @Scope() scope: HrScope,
  ) {
    return this.service.create(companyId, user.id, dto, scope);
  }

  // The register: one row per assigned item
  @Get('items')
  @RequireView('warehouse', 'employeeIssues')
  items(
    @Param('companyId') companyId: string,
    @Query() query: QueryEmployeeIssueItemsDto,
    @Scope() scope: HrScope,
  ) {
    return this.service.findItems(companyId, query, scope);
  }

  @Get('users')
  @RequireView('warehouse', 'employeeIssues')
  users(@Param('companyId') companyId: string, @Scope() scope: HrScope) {
    return this.service.userOptions(companyId, scope);
  }

  // What the signed-in person holds ("My equipment")
  @Get('mine')
  @RequireView('hr', 'myEquipment')
  mine(
    @Param('companyId') companyId: string,
    @CurrentUser() user: { id: string },
  ) {
    return this.service.heldBy(companyId, user.id);
  }

  // What one employee holds — for the employee list and the check before
  // marking someone as having left. HrScopeGuard refuses people out of scope.
  @Get('held/:userId')
  @RequireAnyPermission(
    { module: 'warehouse', page: 'employeeIssues', action: 'view' },
    { module: 'hr', page: 'employees', action: 'edit' },
  )
  held(
    @Param('companyId') companyId: string,
    @Param('userId') userId: string,
  ) {
    return this.service.heldBy(companyId, userId);
  }

  @Get(':id')
  @RequireView('warehouse', 'employeeIssues')
  findOne(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Scope() scope: HrScope,
  ) {
    return this.service.findOne(companyId, id, scope);
  }

  // Issues the hand-over protocol from the shared protocol form. Protocols are
  // one feature across the product: it needs the Protocols right, as in sales.
  @Post(':id/protocol')
  @RequirePermissions(
    { module: 'warehouse', page: 'employeeIssues', action: 'view' },
    { module: 'erp', page: 'protocols', action: 'create' },
  )
  @HttpCode(HttpStatus.OK)
  issueProtocol(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @Body() dto: CreateAcceptanceProtocolDto,
    @Scope() scope: HrScope,
  ) {
    return this.service.issueProtocol(companyId, id, user.id, dto, scope);
  }

  @Post(':id/return')
  @RequireEdit('warehouse', 'employeeIssues')
  @HttpCode(HttpStatus.OK)
  returnItems(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @Body() dto: ReturnEmployeeIssueDto,
    @Scope() scope: HrScope,
  ) {
    return this.service.returnItems(companyId, id, user.id, dto, scope);
  }

  @Post(':id/cancel')
  @RequireDelete('warehouse', 'employeeIssues')
  @HttpCode(HttpStatus.OK)
  cancel(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Scope() scope: HrScope,
  ) {
    return this.service.cancel(companyId, id, scope);
  }
}
