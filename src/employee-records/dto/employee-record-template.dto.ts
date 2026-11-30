import {
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { EmployeeRecordTemplateKind } from '@prisma/client';

export class CreateEmployeeRecordTemplateDto {
  @IsEnum(EmployeeRecordTemplateKind)
  kind: EmployeeRecordTemplateKind;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name: string;

  @IsString()
  @MaxLength(200000)
  content: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

// The kind is fixed once the template exists: its fields belong to that kind
export class UpdateEmployeeRecordTemplateDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200000)
  content?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
