import {
  Equals,
  IsEmail,
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { TrimEnds } from '../../common/decorators/normalize.decorator';

export class StartEmailSignupDto {
  @TrimEnds()
  @IsEmail({}, { message: 'Въведете валиден имейл' })
  @MaxLength(200)
  email: string;

  @IsString()
  @MinLength(8, { message: 'Паролата трябва да е поне 8 знака' })
  @MaxLength(200)
  password: string;

  @TrimEnds()
  @IsString()
  @MinLength(1, { message: 'Въведете име' })
  @MaxLength(100)
  firstName: string;

  @TrimEnds()
  @IsString()
  @MinLength(1, { message: 'Въведете фамилия' })
  @MaxLength(100)
  lastName: string;

  // "Not a robot" token of the widget; required only when the check is on
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  captchaToken?: string;

  // Hidden field no person fills in
  @IsOptional()
  @IsString()
  @MaxLength(200)
  website?: string;
}

export class VerifyEmailSignupDto {
  @IsString()
  @MaxLength(4096)
  token: string;

  @IsString()
  @Matches(/^\d{6}$/, { message: 'Кодът е от 6 цифри' })
  code: string;
}

export class SignupLookupDto {
  // Signup token: from POST /auth/google or POST /signup/email/verify
  @IsString()
  @MaxLength(4096)
  token: string;

  @IsString()
  @Matches(/^\d{9}$|^\d{13}$/, { message: 'ЕИК трябва да е 9 или 13 цифри' })
  eik: string;
}

export class CompleteSignupDto {
  @IsString()
  @MaxLength(4096)
  token: string;

  @IsString()
  @Matches(/^\d{9}$|^\d{13}$/, { message: 'ЕИК трябва да е 9 или 13 цифри' })
  eik: string;

  @TrimEnds()
  @IsString()
  @MinLength(2, { message: 'Въведете име на фирмата' })
  @MaxLength(200)
  companyName: string;

  @TrimEnds()
  @IsString()
  @Matches(/^\+?[\d\s()/.-]{6,30}$/, { message: 'Въведете валиден телефон' })
  phone: string;

  @IsString()
  @MaxLength(60)
  industry: string;

  @IsBoolean()
  @Equals(true, { message: 'Трябва да приемете условията' })
  acceptTerms: boolean;

  @TrimEnds()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string;

  @TrimEnds()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  @TrimEnds()
  @IsOptional()
  @IsString()
  @MaxLength(20)
  postalCode?: string;

  @TrimEnds()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  molName?: string;

  // "Not a robot" token of the widget; required only when the check is on
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  captchaToken?: string;

  // Hidden field no person fills in
  @IsOptional()
  @IsString()
  @MaxLength(200)
  website?: string;
}
