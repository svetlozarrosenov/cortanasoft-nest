import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AcceptanceProtocolsModule } from '../acceptance-protocols/acceptance-protocols.module';
import { AscertainmentProtocolsModule } from '../ascertainment-protocols/ascertainment-protocols.module';
import { ServiceNumberingService } from './service-numbering.service';
import { ServiceOrdersService } from './service-orders.service';
import { ServiceAssetsService } from './service-assets.service';
import { ServiceProtocolsService } from './service-protocols.service';
import { ServiceStockService } from './service-stock.service';
import { CompanyServiceOrdersController } from './company-service-orders.controller';
import { CompanyServiceAssetsController } from './company-service-assets.controller';
import { ServiceContractsService } from './service-contracts.service';
import { CompanyServiceContractsController } from './company-service-contracts.controller';
import { UploadsModule } from '../uploads/uploads.module';
import { OrdersModule } from '../orders/orders.module';

@Module({
  imports: [
    PrismaModule,
    AcceptanceProtocolsModule,
    AscertainmentProtocolsModule,
    UploadsModule,
    OrdersModule,
  ],
  controllers: [
    CompanyServiceOrdersController,
    CompanyServiceAssetsController,
    CompanyServiceContractsController,
  ],
  providers: [
    ServiceNumberingService,
    ServiceOrdersService,
    ServiceAssetsService,
    ServiceProtocolsService,
    ServiceStockService,
    ServiceContractsService,
  ],
  exports: [ServiceOrdersService, ServiceAssetsService],
})
export class ServiceModule {}
