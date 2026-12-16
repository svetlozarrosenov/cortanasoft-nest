import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CompanyAccessGuard } from '../common/guards/company-access.guard';
import { MainTenantGuard } from '../common/guards/main-tenant.guard';
import {
  PermissionsGuard,
  RequireCreate,
  RequireDelete,
  RequireEdit,
  RequireView,
} from '../common/guards/permissions.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CortanaPlansService } from './cortana-plans.service';
import { CortanaPlansStripeService } from './cortana-plans-stripe.service';
import {
  CreatePlanDto,
  MarkPaidDto,
  QueryPlansDto,
  SaveAddonDto,
  UpdatePlanDto,
  UpdatePricingDto,
} from './cortana-plans.dto';

// "Кортана планове": what client companies pay for the system. Exists only in
// the main tenant: MainTenantGuard refuses every other company before the
// role is even looked at. Inside the main tenant the role decides, as usual.
@Controller('companies/:companyId/cortana-plans')
@UseGuards(JwtAuthGuard, CompanyAccessGuard, MainTenantGuard, PermissionsGuard)
export class CortanaPlansController {
  constructor(
    private plans: CortanaPlansService,
    private stripe: CortanaPlansStripeService,
  ) {}

  @Get()
  @RequireView('admin', 'companyPlans')
  list(@Query() query: QueryPlansDto) {
    return this.plans.list(query);
  }

  @Get('pricing')
  @RequireView('admin', 'companyPlans')
  async pricing() {
    const [pricing, addons] = await Promise.all([
      this.plans.getPricing(),
      this.plans.listAddons(),
    ]);
    return { pricing, addons };
  }

  @Put('pricing')
  @RequireEdit('admin', 'companyPlans')
  async updatePricing(@Body() dto: UpdatePricingDto) {
    return { pricing: await this.plans.updatePricing(dto) };
  }

  @Post('addons')
  @RequireEdit('admin', 'companyPlans')
  async createAddon(@Body() dto: SaveAddonDto) {
    return { addons: await this.plans.createAddon(dto) };
  }

  @Put('addons/:addonId')
  @RequireEdit('admin', 'companyPlans')
  async updateAddon(
    @Param('addonId') addonId: string,
    @Body() dto: SaveAddonDto,
  ) {
    return { addons: await this.plans.updateAddon(addonId, dto) };
  }

  @Delete('addons/:addonId')
  @RequireDelete('admin', 'companyPlans')
  async removeAddon(@Param('addonId') addonId: string) {
    return { addons: await this.plans.removeAddon(addonId) };
  }

  @Get('companies-without-plan')
  @RequireCreate('admin', 'companyPlans')
  companiesWithoutPlan() {
    return this.plans.companiesWithoutPlan();
  }

  @Post()
  @RequireCreate('admin', 'companyPlans')
  create(@Body() dto: CreatePlanDto, @CurrentUser() user: { id: string }) {
    return this.plans.createForCompany(dto.tenantCompanyId, user.id);
  }

  @Get(':id')
  @RequireView('admin', 'companyPlans')
  findOne(@Param('id') id: string) {
    return this.plans.findOne(id);
  }

  @Patch(':id')
  @RequireEdit('admin', 'companyPlans')
  async update(
    @Param('id') id: string,
    @Body() dto: UpdatePlanDto,
    @CurrentUser() user: { id: string },
  ) {
    const plan = await this.plans.update(id, user.id, dto);
    // A plan paid by card: Stripe follows what was changed here
    if (dto.status === 'CANCELLED') {
      await this.stripe.cancelSubscription(plan.tenantCompany.id);
    } else {
      await this.stripe.syncSubscription(plan.tenantCompany.id);
    }
    return plan;
  }

  @Post(':id/mark-paid')
  @RequireEdit('admin', 'companyPlans')
  markPaid(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Body() dto: MarkPaidDto,
    @CurrentUser() user: { id: string },
  ) {
    return this.plans.markPaid(companyId, id, user.id, dto);
  }
}
