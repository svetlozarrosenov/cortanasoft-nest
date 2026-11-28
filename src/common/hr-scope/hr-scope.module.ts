import { Global, Module } from '@nestjs/common';
import { HrScopeService } from './hr-scope.service';
import { HrScopeGuard } from './hr-scope.guard';

// Global: every HR module narrows its data by the same scope
@Global()
@Module({
  providers: [HrScopeService, HrScopeGuard],
  exports: [HrScopeService, HrScopeGuard],
})
export class HrScopeModule {}
