import { Controller, Headers, HttpCode, Post, Req } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { CortanaPlansStripeService } from './cortana-plans-stripe.service';

// Where Stripe reports paid and failed invoices. No login: the request is
// trusted only if its signature matches STRIPE_WEBHOOK_SECRET.
@Controller('stripe')
export class StripeWebhookController {
  constructor(private stripe: CortanaPlansStripeService) {}

  @Post('webhook')
  @HttpCode(200)
  webhook(
    @Req() request: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature: string,
  ) {
    return this.stripe.handleWebhook(request.rawBody, signature ?? '');
  }
}
