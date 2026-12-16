import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Lets a request through only when the company in the URL is the main tenant
 * (the platform owner). It looks at the company, never at the person's role:
 * in any other company the routes behind it do not exist, whatever
 * permissions the person holds. Use after CompanyAccessGuard, which proves
 * the person belongs to that company.
 */
@Injectable()
export class MainTenantGuard implements CanActivate {
  constructor(private prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<{ params: { companyId?: string } }>();
    const companyId = request.params.companyId;
    const company = companyId
      ? await this.prisma.company.findUnique({
          where: { id: companyId },
          select: { role: true },
        })
      : null;
    if (company?.role !== 'OWNER') {
      throw new ForbiddenException('Нямате достъп до тази страница.');
    }
    return true;
  }
}
