import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export class ReviewQuestionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  id: string;

  @IsIn(['TEXT', 'RATING'])
  type: 'TEXT' | 'RATING';

  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  title: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  help?: string;

  @IsIn(['BOTH', 'SELF', 'MANAGER'])
  audience: 'BOTH' | 'SELF' | 'MANAGER';

  @IsBoolean()
  required: boolean;
}

export class ScalePointDto {
  @IsInt()
  @Min(1)
  @Max(5)
  value: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  label: string;
}

export class SaveTemplateDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => ReviewQuestionDto)
  questions: ReviewQuestionDto[];

  // 3 to 5 points, lowest first
  @IsArray()
  @ArrayMinSize(3)
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => ScalePointDto)
  scale: ScalePointDto[];
}

export class CreateCycleDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  name: string;

  @IsDateString()
  periodStart: string;

  @IsDateString()
  periodEnd: string;

  @IsDateString()
  @IsOptional()
  selfDueAt?: string;

  @IsDateString()
  @IsOptional()
  managerDueAt?: string;

  @IsBoolean()
  @IsOptional()
  includeSelf?: boolean;

  @IsBoolean()
  @IsOptional()
  useRating?: boolean;

  @IsBoolean()
  @IsOptional()
  requireAck?: boolean;

  @IsString()
  templateId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(2000)
  @IsString({ each: true })
  participantIds: string[];

  // Reviewer per participant where it is not the direct manager: { [userId]: reviewerId }
  @IsObject()
  @IsOptional()
  reviewers?: Record<string, string>;
}

export class UpdateCycleDto {
  @IsString()
  @IsOptional()
  @MaxLength(150)
  name?: string;

  @ValidateIf((_, v) => v !== null)
  @IsDateString()
  @IsOptional()
  selfDueAt?: string | null;

  @ValidateIf((_, v) => v !== null)
  @IsDateString()
  @IsOptional()
  managerDueAt?: string | null;
}

export class AddParticipantsDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  userIds: string[];
}

export class SetReviewerDto {
  @IsString()
  reviewerId: string;
}

export class SaveSelfDto {
  @IsObject()
  answers: Record<string, { text?: string; rating?: number }>;

  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @IsOptional()
  selfRating?: number | null;
}

export class SaveManagerDto {
  @IsObject()
  answers: Record<string, { text?: string; rating?: number }>;

  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @IsOptional()
  finalRating?: number | null;

  @ValidateIf((_, v) => v !== null)
  @IsString()
  @IsOptional()
  @MaxLength(5000)
  privateNote?: string | null;
}

export class AcknowledgeDto {
  @IsString()
  @IsOptional()
  @MaxLength(5000)
  comment?: string;
}

export class ReopenDto {
  @IsIn(['self', 'manager'])
  part: 'self' | 'manager';
}
