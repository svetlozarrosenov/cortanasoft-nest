import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { MAX_PLAN_USERS } from './cortana-plans.pricing';

/** What the client picks in "Избери план". */
export class ChoosePlanDto {
  @IsInt()
  @Min(1)
  @Max(MAX_PLAN_USERS)
  users: number;

  @IsIn(['MONTHLY', 'YEARLY'])
  billing: 'MONTHLY' | 'YEARLY';

  @IsBoolean()
  aiEnabled: boolean;

  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  addonKeys: string[];
}

export class UpdatePricingDto {
  @IsNumber()
  @Min(0)
  basePrice: number;

  @IsInt()
  @Min(1)
  @Max(MAX_PLAN_USERS)
  includedUsers: number;

  @IsNumber()
  @Min(0)
  extraUserPrice: number;

  @IsNumber()
  @Min(0)
  modulePrice: number;

  @IsNumber()
  @Min(0)
  aiPrice: number;

  @IsNumber()
  @Min(0)
  @Max(100)
  yearlyDiscountPercent: number;
}

export class SaveAddonDto {
  @IsString()
  @Matches(/^[a-z0-9-]{2,40}$/, {
    message: 'Ключът е с малки латински букви, цифри и тире',
  })
  key: string;

  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsNumber()
  @Min(0)
  monthlyPrice: number;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}

export class PlanLineDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name: string;

  @IsNumber()
  @Min(0.01)
  quantity: number;

  @IsNumber()
  @Min(0)
  unitPrice: number;
}

export class UpdatePlanDto {
  @IsInt()
  @Min(1)
  @Max(MAX_PLAN_USERS)
  @IsOptional()
  users?: number;

  @IsIn(['MONTHLY', 'YEARLY'])
  @IsOptional()
  billing?: 'MONTHLY' | 'YEARLY';

  @IsIn(['CARD', 'BANK'])
  @IsOptional()
  channel?: 'CARD' | 'BANK';

  @IsBoolean()
  @IsOptional()
  aiEnabled?: boolean;

  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @IsOptional()
  addonKeys?: string[];

  // true = lines written by hand; false = back to the price list
  @IsBoolean()
  @IsOptional()
  custom?: boolean;

  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => PlanLineDto)
  @IsOptional()
  lines?: PlanLineDto[];

  @IsNumber()
  @Min(0)
  @Max(100)
  @IsOptional()
  yearlyDiscountPercent?: number;

  @IsString()
  @IsOptional()
  @MaxLength(5000)
  notes?: string;

  @IsIn(['CANCELLED', 'PENDING', 'PAST_DUE'])
  @IsOptional()
  status?: 'CANCELLED' | 'PENDING' | 'PAST_DUE';
}

export class CreatePlanDto {
  @IsString()
  tenantCompanyId: string;
}

export class MarkPaidDto {
  @IsDateString()
  @IsOptional()
  paidAt?: string;

  @IsIn(['BANK_TRANSFER', 'CARD'])
  method: 'BANK_TRANSFER' | 'CARD';

  @IsString()
  @IsOptional()
  @MaxLength(200)
  reference?: string;
}

export class QueryPlansDto {
  @IsIn(['TRIAL', 'PENDING', 'ACTIVE', 'PAST_DUE', 'CANCELLED'])
  @IsOptional()
  status?: 'TRIAL' | 'PENDING' | 'ACTIVE' | 'PAST_DUE' | 'CANCELLED';

  @IsString()
  @IsOptional()
  @MaxLength(100)
  search?: string;
}
