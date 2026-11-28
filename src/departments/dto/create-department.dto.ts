import { IsString, IsOptional, IsBoolean, ValidateIf } from 'class-validator';

export class CreateDepartmentDto {
  @IsString()
  name: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  code?: string;

  // null clears the parent (top-level department)
  @ValidateIf((_, v) => v !== null)
  @IsOptional()
  @IsString()
  parentId?: string | null;

  // null clears the manager
  @ValidateIf((_, v) => v !== null)
  @IsOptional()
  @IsString()
  managerId?: string | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
