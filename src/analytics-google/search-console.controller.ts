import { Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { SuperAdminGuard } from '../common/guards/super-admin.guard';
import { SearchConsoleService } from './search-console.service';

@Controller('admin/search-console')
@UseGuards(JwtAuthGuard, SuperAdminGuard)
export class SearchConsoleController {
  constructor(private service: SearchConsoleService) {}

  /** Is the connection to Google working, and if not, what is missing */
  @Get('status')
  async getStatus() {
    return { success: true, data: await this.service.getStatus() };
  }

  @Get('overview')
  async getOverview(@Query('days') days?: string) {
    return {
      success: true,
      data: await this.service.getOverview(Number(days) || 28),
    };
  }

  @Get('indexing')
  async getIndexing() {
    return { success: true, data: await this.service.getIndexing() };
  }

  /** Starts a check of every page in the sitemap */
  @Post('indexing/check')
  async startIndexCheck() {
    return { success: true, data: await this.service.startIndexCheck() };
  }

  /** Does the next part of a started check; the last part saves the result */
  @Post('indexing/check/:runId')
  async continueIndexCheck(@Param('runId') runId: string) {
    return {
      success: true,
      data: await this.service.continueIndexCheck(runId),
    };
  }
}
