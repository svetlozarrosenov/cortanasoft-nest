import {
  ArrayNotEmpty,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
} from 'class-validator';
import {
  EmployeeDocumentCategory,
  EmployeeRecordConfirmation,
} from '@prisma/client';

export class CreateEmployeeDocumentDto {
  // The people it is issued to: one, or many for a document meant for all
  @IsArray()
  @ArrayNotEmpty()
  @IsString({ each: true })
  userIds: string[];

  @IsOptional()
  @IsEnum(EmployeeDocumentCategory)
  category?: EmployeeDocumentCategory;

  @IsString()
  title: string;

  @IsOptional()
  @IsString()
  documentDate?: string;

  @IsOptional()
  @IsString()
  notes?: string;

  // What the recipients are expected to do: nothing, read it, or sign it.
  // Left out, each kind of document has its own default.
  @IsOptional()
  @IsEnum(EmployeeRecordConfirmation)
  confirmation?: EmployeeRecordConfirmation;
}
