import { Module } from '@nestjs/common';
import { PerformanceService } from './performance.service';
import { PerformanceCronService } from './performance.cron';
import { CompanyPerformanceController } from './company-performance.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { PushNotificationsModule } from '../push-notifications/push-notifications.module';

@Module({
  imports: [PrismaModule, PushNotificationsModule],
  controllers: [CompanyPerformanceController],
  providers: [PerformanceService, PerformanceCronService],
  exports: [PerformanceService],
})
export class PerformanceModule {}
