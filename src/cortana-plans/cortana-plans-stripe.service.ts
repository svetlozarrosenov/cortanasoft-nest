import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { CortanaPlansService } from './cortana-plans.service';
import { periodAmounts } from './cortana-plans.pricing';

type BillingPlan = NonNullable<
  Awaited<ReturnType<CortanaPlansService['forBilling']>>
>;

/** Id of the Stripe product a plan line is billed as. */
function stripeProductId(line: {
  kind: string;
  key: string | null;
  name: string;
}): string {
  const slug = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);
  switch (line.kind) {
    case 'BASE':
      return 'cortana_base';
    case 'USER':
      return 'cortana_user';
    case 'AI':
      return 'cortana_ai';
    case 'MODULE':
      return `cortana_module_${slug(line.key ?? '')}`;
    case 'ADDON':
      return `cortana_addon_${slug(line.key ?? '')}`;
    default:
      return 'cortana_custom';
  }
}

/**
 * Card payments for Cortana plans through Stripe. Stripe keeps the card and
 * charges on its own schedule; our plan stays the record of what the client
 * pays for. Each paid Stripe invoice becomes an ordinary sale of the main
 * tenant (CortanaPlansService.recordPayment). Without STRIPE_SECRET_KEY the
 * whole thing is off and plans are paid by bank only.
 */
@Injectable()
export class CortanaPlansStripeService {
  private readonly logger = new Logger(CortanaPlansStripeService.name);
  private readonly stripe: Stripe | null;
  private readonly webhookSecret: string;
  private readonly frontendUrl: string;

  constructor(
    config: ConfigService,
    private plans: CortanaPlansService,
  ) {
    const key = config.get<string>('STRIPE_SECRET_KEY') || '';
    this.stripe = key ? new Stripe(key) : null;
    this.webhookSecret = config.get<string>('STRIPE_WEBHOOK_SECRET') || '';
    this.frontendUrl = (
      config.get<string>('FRONTEND_URL') || 'http://localhost:3000'
    ).replace(/\/+$/, '');
  }

  get enabled(): boolean {
    return !!this.stripe;
  }

  private client(): Stripe {
    if (!this.stripe) {
      throw new ServiceUnavailableException(
        'Плащането с карта още не е включено. Обадете ни се.',
      );
    }
    return this.stripe;
  }

  /** The Stripe product of a line; created the first time it is billed. */
  private async ensureProduct(id: string, name: string): Promise<string> {
    const stripe = this.client();
    try {
      await stripe.products.retrieve(id);
    } catch {
      await stripe.products.create({ id, name: name.slice(0, 250) });
    }
    return id;
  }

  /**
   * The plan's lines as Stripe prices: one payment covers a month, or a year
   * with the yearly discount already inside each price.
   */
  private async billingItems(plan: BillingPlan) {
    const amounts = periodAmounts(
      Number(plan.monthlyTotal),
      plan.billing,
      Number(plan.yearlyDiscountPercent),
    );
    const factor = amounts.months * (1 - amounts.discountPercent / 100);
    const interval: 'month' | 'year' =
      plan.billing === 'YEARLY' ? 'year' : 'month';
    const items: {
      quantity: number;
      price_data: {
        currency: string;
        product: string;
        unit_amount: number;
        recurring: { interval: 'month' | 'year' };
      };
    }[] = [];
    for (const line of plan.lines) {
      const quantity = Number(line.quantity);
      const unitAmount = Math.round(Number(line.unitPrice) * factor * 100);
      // Stripe takes whole quantities; a fractional one is billed as a single
      // unit at the full amount of the line
      const whole = Number.isInteger(quantity);
      items.push({
        quantity: whole ? quantity : 1,
        price_data: {
          currency: 'eur',
          product: await this.ensureProduct(
            stripeProductId(line),
            line.kind === 'CUSTOM' ? 'CortanaSoft' : line.name,
          ),
          unit_amount: whole ? unitAmount : Math.round(unitAmount * quantity),
          recurring: { interval },
        },
      });
    }
    return items;
  }

  /** The client's record in Stripe; created the first time they pay. */
  private async ensureCustomer(plan: BillingPlan): Promise<string> {
    if (plan.stripeCustomerId) return plan.stripeCustomerId;
    const customer = await this.client().customers.create({
      name: plan.tenantCompany.name,
      email: plan.customer?.email ?? plan.tenantCompany.email ?? undefined,
      metadata: {
        planId: plan.id,
        tenantCompanyId: plan.tenantCompanyId,
        eik: plan.tenantCompany.eik ?? '',
      },
    });
    await this.plans.setStripeState(plan.id, {
      stripeCustomerId: customer.id,
    });
    return customer.id;
  }

  /**
   * The Stripe page where the client enters a card and starts the
   * subscription for the plan as it is chosen now.
   */
  async createCheckout(tenantCompanyId: string): Promise<{ url: string }> {
    const stripe = this.client();
    const plan = await this.plans.forBilling({ tenantCompanyId });
    if (!plan) throw new NotFoundException('Планът не е намерен');
    if (plan.custom) {
      throw new BadRequestException(
        'Планът ви е по договор. Обадете ни се за плащане.',
      );
    }
    if (plan.stripeSubscriptionId) {
      throw new BadRequestException('Планът вече се плаща с карта.');
    }
    if (plan.lines.length === 0 || Number(plan.monthlyTotal) <= 0) {
      throw new BadRequestException('Първо изберете план.');
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: await this.ensureCustomer(plan),
      line_items: await this.billingItems(plan),
      client_reference_id: plan.id,
      subscription_data: { metadata: { planId: plan.id } },
      success_url: `${this.frontendUrl}/dashboard?plan=paid`,
      cancel_url: `${this.frontendUrl}/dashboard?plan=cancelled`,
    });
    if (!session.url) {
      throw new ServiceUnavailableException(
        'Страницата за плащане не се отвори. Опитайте пак.',
      );
    }
    return { url: session.url };
  }

  /** Stripe's own page for the card, the invoices and cancelling. */
  async createPortal(tenantCompanyId: string): Promise<{ url: string }> {
    const stripe = this.client();
    const plan = await this.plans.forBilling({ tenantCompanyId });
    if (!plan?.stripeCustomerId) {
      throw new BadRequestException('Планът още не се плаща с карта.');
    }
    const session = await stripe.billingPortal.sessions.create({
      customer: plan.stripeCustomerId,
      return_url: `${this.frontendUrl}/dashboard`,
    });
    return { url: session.url };
  }

  /**
   * The plan changed while a card subscription is running: Stripe gets the
   * new lines. Something added is charged at once for the rest of the
   * period; something removed simply costs less from the next payment.
   * Never throws: the plan is already saved and Stripe can be brought in
   * line again by the next change.
   */
  async syncSubscription(tenantCompanyId: string): Promise<void> {
    if (!this.stripe) return;
    try {
      const plan = await this.plans.forBilling({ tenantCompanyId });
      if (!plan?.stripeSubscriptionId || plan.status === 'CANCELLED') return;

      const stripe = this.stripe;
      const subscription = await stripe.subscriptions.retrieve(
        plan.stripeSubscriptionId,
      );
      if (subscription.status === 'canceled') return;

      const current = subscription.items.data;
      const oldTotal = current.reduce(
        (sum, item) =>
          sum + (item.price.unit_amount ?? 0) * (item.quantity ?? 1),
        0,
      );
      const oldInterval = current[0]?.price.recurring?.interval;
      const items = await this.billingItems(plan);
      const newTotal = items.reduce(
        (sum, item) => sum + item.price_data.unit_amount * item.quantity,
        0,
      );
      const newInterval = items[0]?.price_data.recurring.interval;
      if (oldTotal === newTotal && oldInterval === newInterval) return;

      await stripe.subscriptions.update(plan.stripeSubscriptionId, {
        items: [
          ...current.map((item) => ({ id: item.id, deleted: true })),
          ...items,
        ],
        proration_behavior:
          newInterval === oldInterval && newTotal > oldTotal
            ? 'always_invoice'
            : 'none',
      });
    } catch (error) {
      this.logger.error(
        `Stripe subscription of company ${tenantCompanyId} was not updated: ${(error as Error).message}`,
      );
    }
  }

  /** The plan was stopped in the main tenant: the card is not charged again. */
  async cancelSubscription(tenantCompanyId: string): Promise<void> {
    if (!this.stripe) return;
    try {
      const plan = await this.plans.forBilling({ tenantCompanyId });
      if (!plan?.stripeSubscriptionId) return;
      await this.stripe.subscriptions.cancel(plan.stripeSubscriptionId);
    } catch (error) {
      this.logger.error(
        `Stripe subscription of company ${tenantCompanyId} was not cancelled: ${(error as Error).message}`,
      );
    }
  }

  // ---- What Stripe tells us --------------------------------------------------

  /** Verifies the signature and applies one event from Stripe. */
  async handleWebhook(rawBody: Buffer | undefined, signature: string) {
    const stripe = this.client();
    if (!this.webhookSecret) {
      throw new ServiceUnavailableException('Stripe webhook is not configured');
    }
    if (!rawBody) throw new BadRequestException('Missing body');
    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(
        rawBody,
        signature,
        this.webhookSecret,
      );
    } catch {
      throw new BadRequestException('Invalid Stripe signature');
    }

    switch (event.type) {
      case 'checkout.session.completed':
        await this.onCheckoutCompleted(event.data.object);
        break;
      case 'invoice.paid':
        await this.onInvoicePaid(event.data.object);
        break;
      case 'invoice.payment_failed':
        await this.onInvoiceFailed(event.data.object);
        break;
      case 'customer.subscription.deleted':
        await this.onSubscriptionDeleted(event.data.object);
        break;
      default:
        break;
    }
    return { received: true };
  }

  private idOf(value: string | { id: string } | null | undefined) {
    if (!value) return null;
    return typeof value === 'string' ? value : value.id;
  }

  private subscriptionOf(invoice: Stripe.Invoice): string | null {
    return this.idOf(invoice.parent?.subscription_details?.subscription);
  }

  private async onCheckoutCompleted(session: Stripe.Checkout.Session) {
    const subscriptionId = this.idOf(session.subscription);
    const customerId = this.idOf(session.customer);
    const plan = session.client_reference_id
      ? await this.plans.forBilling({ id: session.client_reference_id })
      : await this.plans.findByStripe({ customerId });
    if (!plan || !subscriptionId) return;
    if (plan.stripeSubscriptionId === subscriptionId) return;
    await this.plans.setStripeState(plan.id, {
      stripeSubscriptionId: subscriptionId,
      ...(customerId ? { stripeCustomerId: customerId } : {}),
      channel: 'CARD',
    });
  }

  private async onInvoicePaid(invoice: Stripe.Invoice) {
    if (!invoice.id || invoice.amount_paid <= 0) return;
    // Stripe repeats an event until it gets a 2xx: one sale per invoice
    if (await this.plans.hasStripeInvoice(invoice.id)) return;

    const subscriptionId = this.subscriptionOf(invoice);
    const plan = await this.plans.findByStripe({
      subscriptionId,
      customerId: this.idOf(invoice.customer),
    });
    const mainTenantId = await this.plans.mainTenantId();
    if (!plan || !mainTenantId) {
      this.logger.warn(`Stripe invoice ${invoice.id}: no plan found`);
      return;
    }
    if (subscriptionId && plan.stripeSubscriptionId !== subscriptionId) {
      await this.plans.setStripeState(plan.id, {
        stripeSubscriptionId: subscriptionId,
        channel: 'CARD',
      });
    }

    const paidAt = new Date(
      (invoice.status_transitions?.paid_at ?? invoice.created) * 1000,
    );
    const regular =
      invoice.billing_reason === 'subscription_create' ||
      invoice.billing_reason === 'subscription_cycle';
    if (!regular) {
      await this.plans.recordAdjustment(mainTenantId, plan.id, {
        amount: invoice.amount_paid / 100,
        paidAt,
        stripeInvoiceId: invoice.id,
      });
      return;
    }

    // The period Stripe charged for is on the invoice lines
    const periods = invoice.lines.data
      .map((line) => line.period)
      .filter((period) => period && period.end > period.start);
    const period =
      periods.length > 0
        ? {
            start: new Date(Math.min(...periods.map((p) => p.start)) * 1000),
            end: new Date(Math.max(...periods.map((p) => p.end)) * 1000),
          }
        : undefined;
    if (plan.status === 'CANCELLED') {
      // Paid again after being stopped: the plan runs again
      await this.plans.reactivate(plan.id);
    }
    await this.plans.recordPayment(mainTenantId, plan.id, {
      userId: null,
      paidAt,
      method: 'CARD',
      reference: invoice.id,
      stripeInvoiceId: invoice.id,
      period,
      netPrices: true,
    });
  }

  private async onInvoiceFailed(invoice: Stripe.Invoice) {
    const plan = await this.plans.findByStripe({
      subscriptionId: this.subscriptionOf(invoice),
      customerId: this.idOf(invoice.customer),
    });
    if (!plan || plan.status === 'CANCELLED' || plan.status === 'PAST_DUE') {
      return;
    }
    // A failed first payment leaves the plan as it was (trial or chosen)
    if (plan.status !== 'ACTIVE') return;
    await this.plans.setStripeState(
      plan.id,
      { status: 'PAST_DUE' },
      'Плащането с карта не мина.',
    );
  }

  private async onSubscriptionDeleted(subscription: Stripe.Subscription) {
    const plan = await this.plans.findByStripe({
      subscriptionId: subscription.id,
    });
    if (!plan) return;
    await this.plans.setStripeState(
      plan.id,
      { stripeSubscriptionId: null, status: 'CANCELLED' },
      'Абонаментът с карта е прекратен.',
    );
  }
}
