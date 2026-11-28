import { IsInt, IsNumber, IsOptional, IsString, Max, Min, ValidateIf } from 'class-validator';
import { UpdateEmployeePersonalDto } from './create-employee.dto';

export class UpdateEmployeeDto extends UpdateEmployeePersonalDto {
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(0)
  @Max(365)
  @IsOptional()
  maxVacationDays?: number | null;

  // Позиция от HR > Позиции; null = без позиция
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @IsOptional()
  positionId?: string | null;

  // Лична ставка НА ЧАС; null = наследява от позицията
  @ValidateIf((_, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @IsOptional()
  hourlyRate?: number | null;

}
