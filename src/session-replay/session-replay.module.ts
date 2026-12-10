import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SessionReplayController } from './session-replay.controller';
import { SessionReplayPublicController } from './session-replay-public.controller';
import { SessionReplayService } from './session-replay.service';

@Module({
  imports: [PrismaModule],
  controllers: [SessionReplayController, SessionReplayPublicController],
  providers: [SessionReplayService],
})
export class SessionReplayModule {}
