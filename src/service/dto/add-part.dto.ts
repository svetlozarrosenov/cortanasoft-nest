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

  @IsString()
  @IsOptional()
  inventoryBatchId?: string;

  @IsString()
  @IsOptional()
  inventorySerialId?: string;
}
