import {
  ArrayNotEmpty,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
} from 'class-validator';
import {
  EmployeeRecordConfirmation,
  EmploymentOrderType,
} from '@prisma/client';

export class CreateEmploymentOrderDto {
  // The people it is issued to: one, or many for a document meant for all
  @IsArray()
  @ArrayNotEmpty()
  @IsString({ each: true })
  userIds: string[];

  @IsOptional()
  @IsString()
  number?: string;

  @IsOptional()
  @IsEnum(EmploymentOrderType)
  type?: EmploymentOrderType;

  @IsString()
  date: string;

  @IsString()
  subject: string;

  @IsOptional()
  @IsString()
  content?: string;

  // What the recipients are expected to do: nothing, read it, or sign it.
  // Left out, each kind of document has its own default.
  @IsOptional()
  @IsEnum(EmployeeRecordConfirmation)
  confirmation?: EmployeeRecordConfirmation;
}
