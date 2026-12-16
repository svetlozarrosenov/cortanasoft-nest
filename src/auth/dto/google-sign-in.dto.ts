import { IsString, MaxLength, MinLength } from 'class-validator';

export class GoogleSignInDto {
  // The ID token (JWT) returned by the Google Identity Services button
  @IsString()
  @MinLength(20)
  @MaxLength(4096)
  credential: string;
}
