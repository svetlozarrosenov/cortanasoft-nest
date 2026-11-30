import { IsEnum, IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { EmployeeRecordConfirmation } from '@prisma/client';

export class CreateTerminationDto {
  @IsString()
  userId: string;

  // Договорът, който се прекратява (1:1)
  @IsOptional()
  @IsString()
  contractId?: string;

  @IsString()
  basis: string;

  @IsString()
  date: string;

  @IsOptional()
  @IsString()
  noticeServedAt?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  compensation?: number;

  @IsOptional()
  @IsString()
  notes?: string;

  // What the recipients are expected to do: nothing, read it, or sign it.
  // Left out, each kind of document has its own default.
  @IsOptional()
  @IsEnum(EmployeeRecordConfirmation)
  confirmation?: EmployeeRecordConfirmation;
}
