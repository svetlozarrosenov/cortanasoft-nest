import { Type } from 'class-transformer';
import { PartialType } from '@nestjs/mapped-types';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ServiceContractBilling } from '@prisma/client';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export class ContractAssetDto {
  @IsOptional()
  @IsString()
  assetId?: string;

  // A sold serial number not registered as an item yet: registered on save
  @IsOptional()
  @IsString()
  inventorySerialId?: string;
}

export class CreateServiceContractDto {
  @IsString()
  customerId: string;

  @IsDateString()
  @Matches(DAY, { message: 'Невалидна начална дата' })
  startDate: string;

  @IsDateString()
  @Matches(DAY, { message: 'Невалидна крайна дата' })
  endDate: string;

  @Matches(MONTH, { message: 'Изберете месец на първото посещение' })
  firstVisitMonth: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60)
  visitEveryMonths: number;

  @IsEnum(ServiceContractBilling)
  billing: ServiceContractBilling;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9_999_999)
  price: number;

  @IsOptional()
  @IsString()
  productId?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  tasks?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  excluded?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ContractAssetDto)
  assets?: ContractAssetDto[];
}

export class UpdateServiceContractDto extends PartialType(
  CreateServiceContractDto,
) {}

export class TerminateServiceContractDto {
  @IsDateString()
  @Matches(DAY)
  date: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;
}

export class AddVisitDto {
  @Matches(MONTH, { message: 'Изберете месец' })
  month: string;
}

export class UpdateVisitDto {
  @IsOptional()
  @Matches(MONTH, { message: 'Изберете месец' })
  month?: string;

  // PLANNED brings a skipped or hand-marked visit back
  @IsOptional()
  @IsIn(['PLANNED', 'DONE', 'SKIPPED'])
  status?: 'PLANNED' | 'DONE' | 'SKIPPED';

  @IsOptional()
  @IsDateString()
  @Matches(DAY)
  doneAt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  skipReason?: string;
}

export class OpenVisitDto {
  @IsOptional()
  @IsString()
  technicianId?: string;

  @IsOptional()
  @IsDateString()
  date?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export class ContractSaleDto {
  @IsString()
  @MaxLength(60)
  chargeKey: string;
}

export class UpdateVisitAssetDto {
  @IsOptional()
  @IsBoolean()
  done?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

class PageQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @IsString()
  search?: string;
}

export class QueryServiceContractsDto extends PageQuery {
  @IsOptional()
  @IsIn(['DRAFT', 'ACTIVE', 'EXPIRING', 'EXPIRED', 'TERMINATED'])
  state?: 'DRAFT' | 'ACTIVE' | 'EXPIRING' | 'EXPIRED' | 'TERMINATED';

  @IsOptional()
  @IsString()
  customerId?: string;
}

export class QueryVisitsDto extends PageQuery {
  @IsOptional()
  @IsIn(['overdue', 'month', 'upcoming'])
  scope?: 'overdue' | 'month' | 'upcoming';
}
