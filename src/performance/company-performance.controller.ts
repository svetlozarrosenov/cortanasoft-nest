import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { PerformanceService } from './performance.service';
import {
  AcknowledgeDto,
  AddParticipantsDto,
  CreateCycleDto,
  ReopenDto,
  SaveManagerDto,
  SaveSelfDto,
  SaveTemplateDto,
  SetReviewerDto,
  UpdateCycleDto,
} from './dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CompanyAccessGuard } from '../common/guards/company-access.guard';
import {
  PermissionsGuard,
  RequireAnyPermission,
  RequireCreate,
  RequireDelete,
  RequireEdit,
  RequireView,
} from '../common/guards/permissions.guard';
import { HrScopeGuard, Scope } from '../common/hr-scope/hr-scope.guard';
import type { HrScope } from '../common/hr-scope/hr-scope.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';

// Taking part in a review (own self-assessment, own team's assessments):
// hr.myReviews. Running the cycles: hr.performance. Who may touch a given
// review is decided per review in the service.
const PARTICIPANT = [
  { module: 'hr', page: 'myReviews', action: 'view' },
  { module: 'hr', page: 'performance', action: 'view' },
] as const;

@Controller('companies/:companyId/performance')
@UseGuards(JwtAuthGuard, CompanyAccessGuard, PermissionsGuard, HrScopeGuard)
export class CompanyPerformanceController {
  constructor(private readonly performance: PerformanceService) {}

  // ==================== Templates (HR) ====================

  @Get('templates')
  @RequireView('hr', 'performance')
  listTemplates(@Param('companyId') companyId: string) {
    return this.performance.listTemplates(companyId);
  }

  @Post('templates')
  @RequireCreate('hr', 'performance')
  createTemplate(
    @Param('companyId') companyId: string,
    @Body() dto: SaveTemplateDto,
  ) {
    return this.performance.createTemplate(companyId, dto);
  }

  @Patch('templates/:id')
  @RequireEdit('hr', 'performance')
  updateTemplate(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Body() dto: SaveTemplateDto,
  ) {
    return this.performance.updateTemplate(companyId, id, dto);
  }

  @Delete('templates/:id')
  @RequireDelete('hr', 'performance')
  removeTemplate(@Param('companyId') companyId: string, @Param('id') id: string) {
    return this.performance.removeTemplate(companyId, id);
  }

  // ==================== Cycles (HR) ====================

  @Get('cycles')
  @RequireView('hr', 'performance')
  listCycles(@Param('companyId') companyId: string, @Scope() scope: HrScope) {
    return this.performance.listCycles(companyId, scope);
  }

  @Post('cycles')
  @RequireCreate('hr', 'performance')
  createCycle(
    @Param('companyId') companyId: string,
    @CurrentUser() user: { id: string },
    @Body() dto: CreateCycleDto,
    @Scope() scope: HrScope,
  ) {
    return this.performance.createCycle(companyId, user.id, dto, scope);
  }

  @Get('cycles/:id')
  @RequireView('hr', 'performance')
  getCycle(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Scope() scope: HrScope,
  ) {
    return this.performance.getCycle(companyId, id, scope);
  }

  @Patch('cycles/:id')
  @RequireEdit('hr', 'performance')
  updateCycle(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Body() dto: UpdateCycleDto,
  ) {
    return this.performance.updateCycle(companyId, id, dto);
  }

  @Delete('cycles/:id')
  @RequireDelete('hr', 'performance')
  removeCycle(@Param('companyId') companyId: string, @Param('id') id: string) {
    return this.performance.removeCycle(companyId, id);
  }

  @Post('cycles/:id/launch')
  @RequireEdit('hr', 'performance')
  launch(@Param('companyId') companyId: string, @Param('id') id: string) {
    return this.performance.launchCycle(companyId, id);
  }

  @Post('cycles/:id/close')
  @RequireEdit('hr', 'performance')
  close(@Param('companyId') companyId: string, @Param('id') id: string) {
    return this.performance.closeCycle(companyId, id);
  }

  @Post('cycles/:id/reopen')
  @RequireEdit('hr', 'performance')
  reopenCycle(@Param('companyId') companyId: string, @Param('id') id: string) {
    return this.performance.reopenCycle(companyId, id);
  }

  @Post('cycles/:id/participants')
  @RequireEdit('hr', 'performance')
  addParticipants(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Body() dto: AddParticipantsDto,
    @Scope() scope: HrScope,
  ) {
    return this.performance.addParticipants(companyId, id, dto, scope);
  }

  @Post('cycles/:id/remind')
  @RequireEdit('hr', 'performance')
  remindAll(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Scope() scope: HrScope,
  ) {
    return this.performance.remind(companyId, id, scope);
  }

  @Post('cycles/:id/reviews/:reviewId/remind')
  @RequireEdit('hr', 'performance')
  remindOne(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Param('reviewId') reviewId: string,
    @Scope() scope: HrScope,
  ) {
    return this.performance.remind(companyId, id, scope, reviewId);
  }

  // ==================== My reviews (participants) ====================

  @Get('my')
  @RequireAnyPermission(...PARTICIPANT)
  mine(
    @Param('companyId') companyId: string,
    @CurrentUser() user: { id: string },
  ) {
    return this.performance.mine(companyId, user.id);
  }

  @Get('reviews/:id')
  @RequireAnyPermission(...PARTICIPANT)
  async getReview(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @Scope() scope: HrScope,
  ) {
    const viewer = await this.performance.viewer(companyId, user.id, scope);
    return this.performance.getReview(companyId, id, viewer);
  }

  @Patch('reviews/:id/self')
  @RequireAnyPermission(...PARTICIPANT)
  async saveSelf(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @Body() dto: SaveSelfDto,
    @Scope() scope: HrScope,
  ) {
    const viewer = await this.performance.viewer(companyId, user.id, scope);
    return this.performance.saveSelf(companyId, id, viewer, dto, false);
  }

  @Post('reviews/:id/self/submit')
  @RequireAnyPermission(...PARTICIPANT)
  async submitSelf(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @Body() dto: SaveSelfDto,
    @Scope() scope: HrScope,
  ) {
    const viewer = await this.performance.viewer(companyId, user.id, scope);
    return this.performance.saveSelf(companyId, id, viewer, dto, true);
  }

  @Patch('reviews/:id/manager')
  @RequireAnyPermission(...PARTICIPANT)
  async saveManager(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @Body() dto: SaveManagerDto,
    @Scope() scope: HrScope,
  ) {
    const viewer = await this.performance.viewer(companyId, user.id, scope);
    return this.performance.saveManager(companyId, id, viewer, dto, false);
  }

  @Post('reviews/:id/manager/submit')
  @RequireAnyPermission(...PARTICIPANT)
  async submitManager(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @Body() dto: SaveManagerDto,
    @Scope() scope: HrScope,
  ) {
    const viewer = await this.performance.viewer(companyId, user.id, scope);
    return this.performance.saveManager(companyId, id, viewer, dto, true);
  }

  @Post('reviews/:id/share')
  @RequireAnyPermission(...PARTICIPANT)
  async share(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @Scope() scope: HrScope,
  ) {
    const viewer = await this.performance.viewer(companyId, user.id, scope);
    return this.performance.share(companyId, id, viewer);
  }

  @Post('reviews/:id/acknowledge')
  @RequireAnyPermission(...PARTICIPANT)
  async acknowledge(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @Body() dto: AcknowledgeDto,
    @Scope() scope: HrScope,
  ) {
    const viewer = await this.performance.viewer(companyId, user.id, scope);
    return this.performance.acknowledge(companyId, id, viewer, dto);
  }

  // ==================== HR actions on one review ====================

  @Patch('reviews/:id/reviewer')
  @RequireEdit('hr', 'performance')
  setReviewer(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Body() dto: SetReviewerDto,
    @Scope() scope: HrScope,
  ) {
    return this.performance.setReviewer(companyId, id, dto.reviewerId, scope);
  }

  @Post('reviews/:id/reopen')
  @RequireEdit('hr', 'performance')
  reopen(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Body() dto: ReopenDto,
    @Scope() scope: HrScope,
  ) {
    return this.performance.reopen(companyId, id, dto.part, scope);
  }

  @Delete('reviews/:id')
  @RequireDelete('hr', 'performance')
  removeReview(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Scope() scope: HrScope,
  ) {
    return this.performance.removeReview(companyId, id, scope);
  }
}
