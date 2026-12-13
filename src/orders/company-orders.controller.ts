import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  UseGuards,
  Query,
  Res,
  StreamableFile,
  ForbiddenException,
} from '@nestjs/common';
import type { Response } from 'express';
import { OrdersService } from './orders.service';
import {
  CreateOrderDto,
  UpdateOrderDto,
  QueryOrdersDto,
  QueryUnfulfilledDto,
  FulfillOrderDto,
} from './dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CompanyAccessGuard } from '../common/guards/company-access.guard';
import {
  PermissionsGuard,
  RequireView,
  RequireCreate,
  RequireEdit,
  RequireDelete,
  checkPermission,
} from '../common/guards/permissions.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { ExportService } from '../common/export/export.service';
import type { ExportFormat } from '../common/export/export.service';

// Print groups (several sale lines printed as one invoice line) are behind
// erp.invoiceSummaryLine: without it the form does not show them.
const canPrintGroups = (user: any) =>
  checkPermission(
    user?.currentRole?.permissions,
    'erp',
    'invoiceSummaryLine',
    'view',
  );

// Директните редове (drop-ship) са зад отделно право — роля без него не
// вижда чекбокса в UI-а, а тук отказваме и ръчно пратен payload.
const canDirectDelivery = (user: any) =>
  checkPermission(
    user?.currentRole?.permissions,
    'erp',
    'directDelivery',
    'view',
  );

// Редовете от „Изписване към обект" са зад warehouse.siteIssues
const canSiteIssues = (user: any) =>
  checkPermission(
    user?.currentRole?.permissions,
    'warehouse',
    'siteIssues',
    'view',
  );

// Дропшип заявките (доставчик, покупни цени) в отговора на поръчката са само
// за роли с erp.directDelivery — останалите получават поръчката без тях.
function stripDirectDeliveries<T>(user: any, result: T): T {
  if (canDirectDelivery(user) || !result || typeof result !== 'object') {
    return result;
  }
  const strip = (o: any) => {
    if (o && typeof o === 'object' && 'goodsReceipts' in o) {
      const { goodsReceipts: _omit, ...rest } = o;
      void _omit;
      return rest;
    }
    return o;
  };
  const r: any = result;
  if (Array.isArray(r.data)) return { ...r, data: r.data.map(strip) };
  return strip(r);
}

@Controller('companies/:companyId/orders')
@UseGuards(JwtAuthGuard, CompanyAccessGuard, PermissionsGuard)
export class CompanyOrdersController {
  constructor(
    private readonly ordersService: OrdersService,
    private readonly exportService: ExportService,
  ) {}

  @Post()
  @RequireCreate('erp', 'orders')
  create(
    @Param('companyId') companyId: string,
    @CurrentUser() user: any,
    @Body() dto: CreateOrderDto,
  ) {
    if (
      dto.items?.some((it) => it.directDelivery) &&
      !canDirectDelivery(user)
    ) {
      throw new ForbiddenException(
        'Нямате право да създавате редове с директна доставка',
      );
    }
    if (dto.items?.some((it) => it.siteIssueItemId) && !canSiteIssues(user)) {
      throw new ForbiddenException(
        'Нямате право да добавяте материали от изписване към обект',
      );
    }
    // Only "create sale" in a service request makes such lines
    dto.items?.forEach((it) => (it.serviceOrderPartId = undefined));
    if (!canPrintGroups(user)) {
      dto.items?.forEach((it) => (it.printGroup = undefined));
    }
    return this.ordersService
      .create(companyId, user.id, dto)
      .then((o) => stripDirectDeliveries(user, o));
  }

  @Get()
  @RequireView('erp', 'orders')
  findAll(
    @Param('companyId') companyId: string,
    @Query() query: QueryOrdersDto,
    @CurrentUser() user: any,
  ) {
    return this.ordersService
      .findAll(companyId, query)
      .then((r) => stripDirectDeliveries(user, r));
  }

  // Бройки за табовете над списъка (Отворени / За изпращане / Неплатени / Всички)
  @Get('counts')
  @RequireView('erp', 'orders')
  counts(
    @Param('companyId') companyId: string,
    @Query() query: QueryOrdersDto,
  ) {
    return this.ordersService.countViews(companyId, query);
  }

  // Order items that still need a serial / batch allocation. Used by the
  // ERP "Очакват изписване" dashboard so the admin can see at a glance
  // which paid pre-orders are ready to be fulfilled the moment a goods
  // receipt lands. Returns one row per pending OrderItem with current
  // stock numbers joined in.
  @Get('unfulfilled')
  @RequireView('erp', 'unfulfilled')
  unfulfilled(
    @Param('companyId') companyId: string,
    @Query() query: QueryUnfulfilledDto,
  ) {
    return this.ordersService.findUnfulfilledItems(companyId, query);
  }

  @Get('export')
  @RequireView('erp', 'orders')
  async export(
    @Param('companyId') companyId: string,
    @Query() query: QueryOrdersDto,
    @Query('format') format: ExportFormat = 'xlsx',
    @Res({ passthrough: true }) res: Response,
  ) {
    const { data } = await this.ordersService.findAll(companyId, {
      ...query,
      page: 1,
      limit: 10000,
    });
    const columns = [
      { header: 'Order Number', key: 'orderNumber', width: 15 },
      { header: 'Order Date', key: 'orderDate', width: 15 },
      { header: 'Customer Name', key: 'customerName', width: 25 },
      { header: 'Status', key: 'status', width: 15 },
      { header: 'Payment Status', key: 'paymentStatus', width: 15 },
      { header: 'Subtotal', key: 'subtotal', width: 15 },
      { header: 'VAT Amount', key: 'vatAmount', width: 15 },
      { header: 'Total', key: 'total', width: 15 },
    ];
    const buffer = await this.exportService.generateFile(
      columns,
      data,
      format,
      'Orders',
    );
    const ext = format === 'csv' ? 'csv' : 'xlsx';
    res.set({
      'Content-Type':
        format === 'csv'
          ? 'text/csv'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="orders-${new Date().toISOString().slice(0, 10)}.${ext}"`,
    });
    return new StreamableFile(buffer);
  }

  @Get(':id')
  @RequireView('erp', 'orders')
  findOne(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @CurrentUser() user: any,
  ) {
    return this.ordersService
      .findOne(companyId, id)
      .then((o) => stripDirectDeliveries(user, o));
  }

  @Patch(':id')
  @RequireEdit('erp', 'orders')
  update(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() dto: UpdateOrderDto,
  ) {
    // Без правото могат да се запазят само вече съществуващи директни редове
    return this.ordersService
      .update(companyId, id, dto, {
        canDirectDelivery: canDirectDelivery(user),
        canSiteIssues: canSiteIssues(user),
        canPrintGroups: canPrintGroups(user),
      })
      .then((o) => stripDirectDeliveries(user, o));
  }

  @Post(':id/confirm')
  @RequireEdit('erp', 'orders')
  confirm(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @CurrentUser() user: any,
  ) {
    return this.ordersService
      .confirm(companyId, id)
      .then((o) => stripDirectDeliveries(user, o));
  }

  @Post(':id/cancel')
  @RequireEdit('erp', 'orders')
  cancel(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @CurrentUser() user: any,
  ) {
    return this.ordersService
      .cancel(companyId, id)
      .then((o) => stripDirectDeliveries(user, o));
  }

  // Върната (непотърсена) пратка: като cancel за склада, друг статус
  @Post(':id/return')
  @RequireEdit('erp', 'orders')
  markReturned(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @CurrentUser() user: any,
  ) {
    return this.ordersService
      .cancel(companyId, id, 'RETURNED')
      .then((o) => stripDirectDeliveries(user, o));
  }

  @Post(':id/reopen')
  @RequireEdit('erp', 'orders')
  reopen(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @CurrentUser() user: any,
  ) {
    return this.ordersService
      .reopen(companyId, id)
      .then((o) => stripDirectDeliveries(user, o));
  }

  @Post(':id/issue-expedition')
  @RequireView('erp', 'expeditionNote')
  issueExpedition(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
  ) {
    return this.ordersService.issueExpedition(companyId, id);
  }

  @Get(':id/fulfillment-plan')
  @RequireEdit('erp', 'orders')
  getFulfillmentPlan(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
  ) {
    return this.ordersService.getFulfillmentPlan(companyId, id);
  }

  @Post(':id/fulfill')
  @RequireEdit('erp', 'orders')
  fulfill(
    @Param('companyId') companyId: string,
    @Param('id') id: string,
    @Body() dto: FulfillOrderDto,
  ) {
    return this.ordersService.fulfill(companyId, id, dto);
  }

  @Delete(':id')
  @RequireDelete('erp', 'orders')
  remove(@Param('companyId') companyId: string, @Param('id') id: string) {
    return this.ordersService.remove(companyId, id);
  }
}
