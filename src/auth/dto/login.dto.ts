import {
  IsEmail,
  IsString,
  MinLength,
  IsBoolean,
  IsOptional,
} from 'class-validator';
import { NormalizeEmail, TrimEnds } from '../../common/decorators/normalize.decorator';

export class LoginDto {
  @NormalizeEmail()
  @IsEmail()
  email: string;

  @TrimEnds()
  @IsString()
  // A password this short cannot be right; answered like any wrong one
  @MinLength(6, { message: 'Грешен имейл или парола.' })
  password: string;

  @IsBoolean()
  @IsOptional()
  rememberMe?: boolean;

  @IsBoolean()
  @IsOptional()
  acceptTerms?: boolean;

  // "Not a robot" token; asked for only after a few wrong passwords
  @IsString()
  @IsOptional()
  captchaToken?: string;
}
