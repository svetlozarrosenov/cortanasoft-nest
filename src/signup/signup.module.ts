import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CompanyLookupModule } from '../company-lookup/company-lookup.module';
import { CortanaPlansModule } from '../cortana-plans/cortana-plans.module';
import { SignupController } from './signup.controller';
import { SignupService } from './signup.service';
import { SignupNoticeService } from './signup-notice.service';
import { SignupModulesController } from './signup-modules.controller';
import { BotProtectionModule } from '../bot-protection/bot-protection.module';

@Module({
  imports: [
    AuthModule,
    BotProtectionModule,
    CompanyLookupModule,
    CortanaPlansModule,
  ],
  controllers: [SignupController, SignupModulesController],
  providers: [SignupService, SignupNoticeService],
  exports: [SignupService],
})
export class SignupModule {}
