import {
  IsBoolean,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
} from 'class-validator';

export class SaveSessionReplayConfigDto {
  @IsBoolean()
  isActive: boolean;

  @IsUrl({ protocols: ['https'], require_protocol: true, require_tld: true })
  @MaxLength(300)
  baseUrl: string;

  @Matches(/^sr_[0-9a-f]{16,64}$/)
  siteKey: string;

  // Empty or missing keeps the saved one.
  @IsOptional()
  @IsString()
  @MaxLength(300)
  secret?: string;
}
