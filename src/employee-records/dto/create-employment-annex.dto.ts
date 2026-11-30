import { IsEnum, IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { EmployeeRecordConfirmation } from '@prisma/client';

export class CreateEmploymentAnnexDto {
  @IsString()
  userId: string;

  @IsString()
  contractId: string;

  @IsOptional()
  @IsString()
  number?: string;

  @IsString()
  effectiveDate: string;

  @IsOptional()
  @IsString()
  reason?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  newSalary?: number;

  @IsOptional()
  @IsString()
  newPosition?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  newWorkingHours?: number;

  @IsOptional()
  @IsString()
  newEndDate?: string;

  @IsOptional()
  @IsString()
  notes?: string;

  // What the recipients are expected to do: nothing, read it, or sign it.
  // Left out, each kind of document has its own default.
  @IsOptional()
  @IsEnum(EmployeeRecordConfirmation)
  confirmation?: EmployeeRecordConfirmation;
}
