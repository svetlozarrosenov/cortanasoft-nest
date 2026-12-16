import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { OrdersModule } from '../orders/orders.module';
import { PaymentsModule } from '../payments/payments.module';
import { MainTenantGuard } from '../common/guards/main-tenant.guard';
import { CortanaPlansController } from './cortana-plans.controller';
import { CortanaPlansService } from './cortana-plans.service';
import { CortanaPlansStripeService } from './cortana-plans-stripe.service';
import { StripeWebhookController } from './stripe-webhook.controller';

@Module({
  imports: [PrismaModule, OrdersModule, PaymentsModule],
  controllers: [CortanaPlansController, StripeWebhookController],
  providers: [CortanaPlansService, CortanaPlansStripeService, MainTenantGuard],
  exports: [CortanaPlansService, CortanaPlansStripeService],
})
export class CortanaPlansModule {}
