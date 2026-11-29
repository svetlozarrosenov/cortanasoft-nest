import {
  IsString,
  IsOptional,
  IsDateString,
  IsArray,
  ArrayMinSize,
  ValidateNested,
  IsNumber,
  Min,
  Max,
  IsNotEmpty,
  IsEnum,
  IsIn,
  IsInt,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { EmployeeReturnOutcome } from '@prisma/client';

export class EmployeeIssueItemDto {
  @IsString()
  @IsNotEmpty()
  productId: string;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  quantity: number;

  // Explicitly chosen batch; without it — automatic (FEFO/FIFO)
  @IsString()
  @IsOptional()
  inventoryBatchId?: string;

  // Serial products only: one line = one number
  @IsString()
  @IsOptional()
  inventorySerialId?: string;

  // State at hand-over
  @IsString()
  @IsOptional()
  @MaxLength(300)
  condition?: string;
}

export class CreateEmployeeIssueDto {
  // The employee who receives the items
  @IsString()
  @IsNotEmpty()
  userId: string;

  @IsString()
  @IsNotEmpty()
  locationId: string;

  // The day of the hand-over (YYYY-MM-DD); today when omitted
  @IsDateString()
  @IsOptional()
  issueDate?: string;

  // Who hands the items over; the current user when omitted
  @IsString()
  @IsOptional()
  issuedById?: string;

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  notes?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => EmployeeIssueItemDto)
  items: EmployeeIssueItemDto[];
}

export class EmployeeReturnItemDto {
  @IsString()
  @IsNotEmpty()
  itemId: string;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  quantity: number;

  @IsEnum(EmployeeReturnOutcome)
  @IsOptional()
  outcome?: EmployeeReturnOutcome;

  // State at return
  @IsString()
  @IsOptional()
  @MaxLength(300)
  condition?: string;
}

export class ReturnEmployeeIssueDto {
  // The day of the return (YYYY-MM-DD); today when omitted
  @IsDateString()
  @IsOptional()
  returnedAt?: string;

  // Who takes the items back; the current user when omitted
  @IsString()
  @IsOptional()
  receivedById?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => EmployeeReturnItemDto)
  items: EmployeeReturnItemDto[];
}

export class QueryEmployeeIssueItemsDto {
  @IsString()
  @IsOptional()
  search?: string;

  // The item's status; 'all' (default) lists everything
  @IsIn(['held', 'returned', 'scrapped', 'lost', 'cancelled', 'all'])
  @IsOptional()
  state?: 'held' | 'returned' | 'scrapped' | 'lost' | 'cancelled' | 'all';

  @IsString()
  @IsOptional()
  userId?: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  page?: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  @IsOptional()
  limit?: number;
}
