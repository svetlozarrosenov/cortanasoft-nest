import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { AuthService } from '../auth/auth.service';
import { SignupService } from './signup.service';
import { BotProtectionService } from '../bot-protection/bot-protection.service';
import {
  CompleteSignupDto,
  SignupLookupDto,
  StartEmailSignupDto,
  VerifyEmailSignupDto,
} from './dto/signup.dto';

// Online registration of a company. No session yet: every call that does
// something is authorised by a signup token, from POST /auth/google or from
// POST /signup/email/verify.
@Controller('signup')
@UseGuards(ThrottlerGuard)
export class SignupController {
  constructor(
    private signupService: SignupService,
    private authService: AuthService,
    private botProtection: BotProtectionService,
  ) {}

  // What the registration form needs to protect itself: the public key of
  // the "not a robot" widget, or null when that check is off
  @Get('protection')
  getProtection() {
    return { captchaSiteKey: this.botProtection.getSiteKey() };
  }

  @Get('industries')
  getIndustries() {
    return { industries: this.signupService.listIndustries() };
  }

  // Registration with email and password, step 1: sends a code to the address
  @Post('email/start')
  @Throttle({
    short: { limit: 3, ttl: 60000 },
    long: { limit: 8, ttl: 600000 },
  })
  @HttpCode(HttpStatus.OK)
  async startEmail(@Body() dto: StartEmailSignupDto, @Req() request: Request) {
    const { captchaToken, website, ...account } = dto;
    this.botProtection.assertHuman(website);
    await this.botProtection.assertCaptcha(captchaToken, request.ip);
    this.botProtection.countVerificationEmail(account.email);
    return {
      success: true,
      ...(await this.authService.startEmailSignup(account)),
    };
  }

  // Step 2: the code. Few tries per window, the code is only six digits.
  @Post('email/verify')
  @Throttle({
    short: { limit: 5, ttl: 60000 },
    long: { limit: 15, ttl: 600000 },
  })
  @HttpCode(HttpStatus.OK)
  verifyEmail(@Body() dto: VerifyEmailSignupDto) {
    return {
      success: true,
      ...this.authService.verifyEmailSignup(dto.token, dto.code),
    };
  }

  @Post('company-lookup')
  @Throttle({
    short: { limit: 6, ttl: 60000 },
    long: { limit: 20, ttl: 600000 },
  })
  @HttpCode(HttpStatus.OK)
  lookup(@Body() dto: SignupLookupDto) {
    return this.signupService.lookupCompany(dto.token, dto.eik);
  }

  @Post('complete')
  @Throttle({
    short: { limit: 5, ttl: 60000 },
    long: { limit: 10, ttl: 600000 },
  })
  @HttpCode(HttpStatus.OK)
  async complete(
    @Body() dto: CompleteSignupDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { token, ...input } = dto;
    this.botProtection.assertHuman(input.website);
    await this.botProtection.assertCaptcha(input.captchaToken, request.ip);
    await this.botProtection.assertRegistrationAllowed(request.ip);
    const result = await this.signupService.completeSignup(token, {
      eik: input.eik,
      companyName: input.companyName,
      phone: input.phone,
      industry: input.industry,
      address: input.address,
      city: input.city,
      postalCode: input.postalCode,
      molName: input.molName,
      ipAddress: request.ip,
      userAgent: request.get('user-agent'),
    });

    response.cookie(
      'access_token',
      result.accessToken,
      this.authService.getCookieOptions(result.rememberMe),
    );
    return { success: true, user: result.user };
  }
}
