import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { SuperAdminGuard } from '../common/guards/super-admin.guard';
import { SessionReplayService } from './session-replay.service';
import { SaveSessionReplayConfigDto } from './dto/save-config.dto';

@Controller('admin/session-replay')
@UseGuards(JwtAuthGuard, SuperAdminGuard)
export class SessionReplayController {
  constructor(private service: SessionReplayService) {}

  @Get('config')
  async getConfig() {
    return { success: true, config: await this.service.getConfig() };
  }

  @Put('config')
  async saveConfig(@Body() dto: SaveSessionReplayConfigDto) {
    return { success: true, config: await this.service.saveConfig(dto) };
  }
}
