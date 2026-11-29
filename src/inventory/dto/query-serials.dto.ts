import {
  IsOptional,
  IsString,
  IsInt,
  Min,
  Max,
  IsIn,
  IsBoolean,
} from 'class-validator';
import { Type, Transform } from 'class-transformer';

export class QuerySerialsDto {
  @IsOptional()
  @IsString()
  productId?: string;

  @IsOptional()
  @IsString()
  locationId?: string;

  @IsOptional()
  @IsString()
  @IsIn([
    'IN_STOCK',
    'RESERVED',
    'SOLD',
    'RETURNED',
    'SCRAPPED',
    'ON_SITE',
    'ASSIGNED',
  ])
  status?: string;

  @IsOptional()
  @IsString()
  search?: string;

  // Only stock that may be sold: leaves out company equipment
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  forSale?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}
