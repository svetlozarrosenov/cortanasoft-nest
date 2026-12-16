import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { normalizePermissions } from '../../common/config/permissions.config';

export interface JwtPayload {
  sub: string;
  email: string;
  companyId: string;
  roleId: string;
  // „Влез като" от администрацията: id на админа, издал токена (1 час)
  impersonatedBy?: string;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    configService: ConfigService,
    private prisma: PrismaService,
  ) {
    const secret = configService.get<string>('JWT_SECRET');
    if (!secret) {
      throw new Error('JWT_SECRET is not defined');
    }

    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        (request: Request) => {
          return request?.cookies?.access_token;
        },
      ]),
      ignoreExpiration: false,
      secretOrKey: secret,
    });
  }

  async validate(payload: JwtPayload) {
    // Tokens signed for another purpose (e.g. Google signup) carry no user id
    // and must never work as an access token.
    if (!payload?.sub || (payload as { purpose?: string }).purpose) {
      throw new UnauthorizedException();
    }
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      include: {
        userCompanies: {
          include: {
            company: {
              include: {
                currency: true,
              },
            },
            role: true,
          },
        },
      },
    });

    if (!user || !user.isActive || !user.loginEnabled) {
      throw new UnauthorizedException('User not found or inactive');
    }

    // Намираме текущата компания от JWT payload
    const currentUserCompany = user.userCompanies.find(
      (uc) => uc.companyId === payload.companyId,
    );

    if (!currentUserCompany) {
      throw new UnauthorizedException('Invalid company access');
    }

    if (!currentUserCompany.company.isActive) {
      throw new UnauthorizedException('Company is inactive');
    }

    const { password, ...userWithoutPassword } = user;

    // Normalize role permissions to fill in missing tables/columns from config
    const normalizedRole = {
      ...currentUserCompany.role,
      permissions: normalizePermissions(currentUserCompany.role.permissions as any),
    };

    return {
      id: userWithoutPassword.id,
      email: userWithoutPassword.email,
      firstName: userWithoutPassword.firstName,
      lastName: userWithoutPassword.lastName,
      middleName: userWithoutPassword.middleName,
      phone: userWithoutPassword.phone,
      isActive: userWithoutPassword.isActive,
      termsAcceptedAt: userWithoutPassword.termsAcceptedAt,
      currentCompany: currentUserCompany.company,
      currentRole: normalizedRole,
      isSuperAdmin: currentUserCompany.company.role === 'OWNER',
      // Партньорски акаунт (виж UserCompany.partnerCustomerId): customers
      // endpoint-ите ограничават видимостта до този партньор и клиентите му
      partnerCustomerId: currentUserCompany.partnerCustomerId ?? null,
      // Сесия „Влез като" — frontend-ът показва лента, чувствителните действия са спрени
      impersonatedBy: payload.impersonatedBy ?? null,
      companies: user.userCompanies.map((uc) => ({
        id: uc.company.id,
        name: uc.company.name,
        eik: uc.company.eik,
        // For the company switcher and the switch transition
        logoUrl: uc.company.logoUrl ?? null,
        // The platform's own company: shown with the product logo when it has none
        isOwner: uc.company.role === 'OWNER',
        role: uc.role,
        isDefault: uc.isDefault,
      })),
    };
  }
}
