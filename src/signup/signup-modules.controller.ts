import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { IsBoolean } from 'class-validator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CompanyAccessGuard } from '../common/guards/company-access.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { SignupService } from './signup.service';
import { ChoosePlanDto } from '../cortana-plans/cortana-plans.dto';

class SetModuleDto {
  @IsBoolean()
  enabled: boolean;
}

// Modules and plan of a self-registered company, managed by the person who
// registered it. The service refuses every other company and every other user.
@Controller('companies/:companyId/self-service')
@UseGuards(JwtAuthGuard, CompanyAccessGuard)
export class SignupModulesController {
  constructor(private signupService: SignupService) {}

  @Get('modules')
  list(
    @Param('companyId') companyId: string,
    @CurrentUser() user: { id: string },
  ) {
    return this.signupService.listModules(companyId, user.id);
  }

  @Put('modules/:moduleKey')
  set(
    @Param('companyId') companyId: string,
    @Param('moduleKey') moduleKey: string,
    @Body() dto: SetModuleDto,
    @CurrentUser() user: { id: string },
  ) {
    return this.signupService.setModule(
      companyId,
      user.id,
      moduleKey,
      dto.enabled,
    );
  }

  @Get('plan')
  getPlan(
    @Param('companyId') companyId: string,
    @CurrentUser() user: { id: string },
  ) {
    return this.signupService.getPlan(companyId, user.id);
  }

  @Put('plan')
  choosePlan(
    @Param('companyId') companyId: string,
    @Body() dto: ChoosePlanDto,
    @CurrentUser() user: { id: string },
  ) {
    return this.signupService.choosePlan(companyId, user.id, dto);
  }

  @Post('plan/checkout')
  startCardPayment(
    @Param('companyId') companyId: string,
    @CurrentUser() user: { id: string },
  ) {
    return this.signupService.startCardPayment(companyId, user.id);
  }

  @Post('plan/portal')
  openBillingPortal(
    @Param('companyId') companyId: string,
    @CurrentUser() user: { id: string },
  ) {
    return this.signupService.openBillingPortal(companyId, user.id);
  }
}
