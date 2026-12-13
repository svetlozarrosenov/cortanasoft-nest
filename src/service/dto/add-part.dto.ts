import { IsString, IsOptional, IsNumber, IsEnum, Min } from 'class-validator';
import { ServicePartSource } from '@prisma/client';

export class AddServicePartDto {
  @IsString()
  productId: string;

  @IsEnum(ServicePartSource)
  @IsOptional()
  source?: ServicePartSource;

  @IsNumber()
  @Min(0.001)
  quantity: number;

  // Price of one unit for the customer; empty = the product's sale price.
  @IsNumber()
  @Min(0)
  @IsOptional()
  unitPrice?: number;

  // Warehouse to take the part from; needed only when the product is in
  // stock in more than one. A chosen serial or batch decides it by itself.
  @IsString()
  @IsOptional()
  locationId?: string;

  @IsString()
  @IsOptional()
  inventoryBatchId?: string;

  @IsString()
  @IsOptional()
  inventorySerialId?: string;
}
