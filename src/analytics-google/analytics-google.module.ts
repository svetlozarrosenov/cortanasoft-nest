import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AnalyticsGoogleController } from './analytics-google.controller';
import { AnalyticsGooglePublicController } from './analytics-google-public.controller';
import { AnalyticsGoogleService } from './analytics-google.service';
import { SearchConsoleController } from './search-console.controller';
import { SearchConsoleService } from './search-console.service';

@Module({
  imports: [PrismaModule],
  controllers: [
    AnalyticsGoogleController,
    AnalyticsGooglePublicController,
    SearchConsoleController,
  ],
  providers: [AnalyticsGoogleService, SearchConsoleService],
})
export class AnalyticsGoogleModule {}
