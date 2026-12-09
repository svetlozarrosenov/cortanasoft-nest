import {
  IsString,
  IsOptional,
  IsDateString,
  IsNumber,
  IsArray,
  ValidateNested,
  Min,
  IsBoolean,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  CreateGoodsReceiptItemDto,
  CreateGoodsReceiptExpenseDto,
} from './create-goods-receipt.dto';

export class UpdateGoodsReceiptDto {
  @IsDateString()
  @IsOptional()
  receiptDate?: string;

  // Очаквана дата на товарене (планиране)
  @IsDateString()
  @IsOptional()
  expectedShipDate?: string | null;

  // Planned date for paying the supplier (planning)
  @IsDateString()
  @IsOptional()
  expectedPaymentDate?: string | null;

  @IsString()
  @IsOptional()
  locationId?: string;

  @IsString()
  @IsOptional()
  supplierId?: string;

  @IsString()
  @IsOptional()
  invoiceNumber?: string;

  @IsDateString()
  @IsOptional()
  invoiceDate?: string;

  @IsString()
  @IsOptional()
  notes?: string;

  @IsString()
  @IsOptional()
  currencyId?: string;

  @IsNumber()
  @IsOptional()
  @Min(0.000001)
  exchangeRate?: number;

  @IsString()
  @IsOptional()
  attachmentUrl?: string;

  @IsBoolean()
  @IsOptional()
  reverseChargeVat?: boolean;

  @IsArray()
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => CreateGoodsReceiptItemDto)
  items?: CreateGoodsReceiptItemDto[];

  @IsArray()
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => CreateGoodsReceiptExpenseDto)
  expenses?: CreateGoodsReceiptExpenseDto[];
}
