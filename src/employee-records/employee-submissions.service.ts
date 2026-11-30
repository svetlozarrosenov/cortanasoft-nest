import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  EmployeeSubmissionCategory,
  EmployeeSubmissionStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EmployeeRecordNumberingService } from './employee-record-numbering.service';
import { EmployeeRecordAuditService } from './employee-record-audit.service';

const SUBMISSION_INCLUDE = {
  files: { orderBy: { createdAt: 'desc' as const } },
} satisfies Prisma.EmployeeSubmissionInclude;

/**
 * Входящи електронни документи от служителите (чл. 9 от наредбата):
 * регистрират се с пореден входящ номер. The employee sees the number, the
 * date and the time in "My dossier"; nothing is sent out.
 */
@Injectable()
export class EmployeeSubmissionsService {
  constructor(
    private prisma: PrismaService,
    private numbering: EmployeeRecordNumberingService,
    private audit: EmployeeRecordAuditService,
  ) {}

  /** Подаване от служител (Моето досие). */
  async create(
    companyId: string,
    userId: string,
    dto: {
      category?: EmployeeSubmissionCategory;
      subject: string;
      content?: string;
    },
  ) {
    const submission = await this.prisma.$transaction(async (tx) => {
      const regNumber = await this.numbering.next('submission', companyId, tx);
      return tx.employeeSubmission.create({
        data: {
          regNumber,
          category: dto.category ?? 'APPLICATION',
          subject: dto.subject,
          content: dto.content ?? null,
          userId,
          companyId,
        },
        include: SUBMISSION_INCLUDE,
      });
    });

    await this.audit.log(companyId, {
      action: 'SUBMISSION',
      actorId: userId,
      targetUserId: userId,
      entityType: 'employeeSubmission',
      entityId: submission.id,
      detail: `${submission.regNumber} — ${submission.subject}`,
    });

    return submission;
  }

  /**
   * What still waits for HR: a submission until it is answered and a copy
   * request until it is fulfilled or rejected.
   */
  async openCount(companyId: string) {
    const [submissions, copies] = await Promise.all([
      this.prisma.employeeSubmission.count({
        where: { companyId, status: { not: 'ANSWERED' } },
      }),
      this.prisma.dossierCopyRequest.count({
        where: { companyId, status: 'PENDING' },
      }),
    ]);
    return submissions + copies;
  }

  async findAll(
    companyId: string,
    query: {
      status?: EmployeeSubmissionStatus;
      userId?: string;
      page?: number;
      limit?: number;
    },
  ) {
    const page = Number(query.page) || 1;
    const limit = Math.min(Number(query.limit) || 50, 200);
    const where: Prisma.EmployeeSubmissionWhereInput = {
      companyId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.userId ? { userId: query.userId } : {}),
    };
    const [data, total] = await Promise.all([
      this.prisma.employeeSubmission.findMany({
        where,
        include: SUBMISSION_INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.employeeSubmission.count({ where }),
    ]);
    return {
      data: await this.withUsers(data),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async findMine(companyId: string, userId: string) {
    const data = await this.prisma.employeeSubmission.findMany({
      where: { companyId, userId },
      include: SUBMISSION_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });
    return { data, meta: { total: data.length } };
  }

  async findOne(companyId: string, id: string) {
    const submission = await this.prisma.employeeSubmission.findFirst({
      where: { id, companyId },
      include: SUBMISSION_INCLUDE,
    });
    if (!submission) throw new NotFoundException('Документът не е намерен');
    const [enriched] = await this.withUsers([submission]);
    return enriched;
  }

  /** Ownership guard за файлове към входящ документ от самия служител. */
  async assertOwn(companyId: string, id: string, userId: string) {
    const submission = await this.prisma.employeeSubmission.findFirst({
      where: { id, companyId },
      select: { userId: true, status: true },
    });
    if (!submission) throw new NotFoundException('Документът не е намерен');
    if (submission.userId !== userId) {
      throw new ForbiddenException('Нямате достъп до този документ');
    }
    return submission;
  }

  /** HR: смяна на статус / отговор. Отговорът се съобщава на служителя. */
  async answer(
    companyId: string,
    id: string,
    actor: { id: string; email?: string },
    dto: { status: EmployeeSubmissionStatus; answer?: string },
  ) {
    const submission = await this.findOne(companyId, id);
    const updated = await this.prisma.employeeSubmission.update({
      where: { id },
      data: {
        status: dto.status,
        ...(dto.status === 'ANSWERED'
          ? {
              answer: dto.answer ?? null,
              answeredById: actor.id,
              answeredAt: new Date(),
            }
          : {}),
      },
      include: SUBMISSION_INCLUDE,
    });

    await this.audit.log(companyId, {
      action: 'UPDATE',
      actorId: actor.id,
      actorEmail: actor.email ?? null,
      targetUserId: submission.userId,
      entityType: 'employeeSubmission',
      entityId: id,
      detail: `${submission.regNumber} → ${dto.status}`,
    });

    return updated;
  }

  private async withUsers<T extends { userId: string }>(rows: T[]) {
    const userIds = [...new Set(rows.map((r) => r.userId))];
    const users = await this.prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, firstName: true, lastName: true, email: true },
    });
    const map = new Map(users.map((u) => [u.id, u]));
    return rows.map((r) => ({ ...r, user: map.get(r.userId) ?? null }));
  }
}
