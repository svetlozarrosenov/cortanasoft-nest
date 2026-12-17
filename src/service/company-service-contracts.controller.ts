import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ServiceContractsService } from './service-contracts.service';
import {
  AddVisitDto,
  ContractSaleDto,
  CreateServiceContractDto,
  OpenVisitDto,
  QueryServiceContractsDto,
  QueryVisitsDto,
  TerminateServiceContractDto,
  UpdateServiceContractDto,
  UpdateVisitDto,
} from './dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CompanyAccessGuard } from '../common/guards/company-access.guard';
import {
  PermissionsGuard,
  RequireCreate,
  RequireDelete,
  RequireEdit,
  RequireView,
  checkPermission,
} from '../common/guards/permissions.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';

type RequestUser = {
  id: string;
  currentRole: { permissions: Parameters<typeof checkPermission>[0] };
};

@Controller('companies/:companyId/service-contracts')
@UseGuards(JwtAuthGuard, CompanyAccessGuard, PermissionsGuard)
export class CompanyServiceContractsController {
  constructor(private readonly contracts: ServiceContractsService) {}

  @Get()
  @RequireView('service', 'maintenance')
  findAll(
    @Param('companyId') companyId: string,
    @Query() query: QueryServiceContractsDto,
  ) {
    return this.contracts.findAll(companyId, query);
  }

  @Get('summary')
  @RequireView('service', 'maintenance')
  summary(@Param('companyId') companyId: string) {
    return this.contracts.summary(companyId);
  }

  @Get('visits')
  @RequireView('service', 'maintenance')
  visits(
    @Param('companyId') companyId: string,
    @Query() query: QueryVisitsDto,
  ) {
    return this.contracts.findVisits(companyId, query);
  }

  @Get('due-charges')
  @RequireView('service', 'maintenance')
  async dueCharges(@Param('companyId') companyId: string) {
    return { data: await this.contracts.dueCharges(companyId) };
  }

  @Post()
  @RequireCreate('service', 'maintenance')
  create(
    @Param('companyId') companyId: string,
    @Body() dto: CreateServiceContractDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.contracts.create(companyId, user.id, dto);
  }

  @Patch('visits/:visitId')
  @RequireEdit('service', 'maintenance')
  updateVisit(
    @Param('companyId') companyId: string,
    @Param('visitId') visitId: string,
    @Body() dto: UpdateVisitDto,
  ) {
    return this.contracts.updateVisit(companyId, visitId, dto);
  }

  @Post('visits/:visitId/open')
  @RequireView('service', 'maintenance')
  openVisit(
    @Param('companyId') companyId: string,
    @Param('visitId') visitId: string,
    @Body() dto: OpenVisitDto,
    @CurrentUser() user: RequestUser,
  ) {
    if (
      !checkPermission(
        user.currentRole.permissions,
        'service',
        'orders',
        'create',
      )
    ) {
      throw new ForbiddenException('Нямате право да създавате сервизни заявки');
    }
    return this.contracts.openVisit(companyId, visitId, user.id, dto);
  }

  @Get(':id')
  @RequireView('service', 'maintenance')
  findOne(@Param('companyId') companyId: string, @Param('id') id: string) {
    return this.contracts.findOne(companyId, id);
  }

  @Patch(':id')
  @RequireEdit('service', 'maintenance')
  update(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Body() dto: UpdateServiceContractDto,
  ) {
    return this.contracts.update(companyId, id, dto);
  }

  @Delete(':id')
  @RequireDelete('service', 'maintenance')
  remove(@Param('companyId') companyId: string, @Param('id') id: string) {
    return this.contracts.remove(companyId, id);
  }

  @Post(':id/activate')
  @RequireEdit('service', 'maintenance')
  activate(@Param('companyId') companyId: string, @Param('id') id: string) {
    return this.contracts.activate(companyId, id);
  }

  @Post(':id/terminate')
  @RequireEdit('service', 'maintenance')
  terminate(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Body() dto: TerminateServiceContractDto,
  ) {
    return this.contracts.terminate(companyId, id, dto);
  }

  @Post(':id/renew')
  @RequireCreate('service', 'maintenance')
  renew(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.contracts.renew(companyId, id, user.id);
  }

  @Post(':id/visits')
  @RequireEdit('service', 'maintenance')
  addVisit(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Body() dto: AddVisitDto,
  ) {
    return this.contracts.addVisit(companyId, id, dto.month);
  }

  @Post(':id/sale')
  @RequireEdit('service', 'maintenance')
  createSale(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Body() dto: ContractSaleDto,
    @CurrentUser() user: RequestUser,
  ) {
    if (
      !checkPermission(user.currentRole.permissions, 'erp', 'orders', 'create')
    ) {
      throw new ForbiddenException('Нямате право да създавате продажби');
    }
    return this.contracts.createSale(companyId, id, user.id, dto.chargeKey);
  }
}
