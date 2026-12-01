import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  EmployeeRecordNumberingService,
  withNumber,
} from './employee-record-numbering.service';
import { EmployeeRecordAuditService } from './employee-record-audit.service';
import {
  EmployeeRecordRecipientsService,
  RECIPIENT_SELECT,
  withRecipientState,
} from './employee-record-recipients.service';
import { CreateEmploymentContractDto } from './dto';

@Injectable()
export class EmploymentContractsService {
  constructor(
    private prisma: PrismaService,
    private numbering: EmployeeRecordNumberingService,
    private audit: EmployeeRecordAuditService,
    private recipients: EmployeeRecordRecipientsService,
  ) {}

  private readonly include = {
    files: { orderBy: { createdAt: 'desc' as const } },
    recipients: { select: RECIPIENT_SELECT },
    annexes: { orderBy: { effectiveDate: 'desc' as const } },
    termination: true,
    _count: { select: { files: true, annexes: true } },
  };

  async findAll(companyId: string, userId?: string) {
    const data = await this.prisma.employmentContract.findMany({
      where: { companyId, ...(userId ? { userId } : {}) },
      include: this.include,
      orderBy: { startDate: 'desc' },
    });
    return {
      data: data.map((d) => withRecipientState('employmentContract', d)),
      meta: { total: data.length },
    };
  }

  async findOne(companyId: string, id: string) {
    const contract = await this.prisma.employmentContract.findFirst({
      where: { id, companyId },
      include: this.include,
    });
    if (!contract) {
      throw new NotFoundException('Трудовият договор не е намерен');
    }
    return withRecipientState('employmentContract', contract);
  }

  async create(
    companyId: string,
    userId: string,
    dto: CreateEmploymentContractDto,
  ) {
    const contract = await this.prisma.$transaction(async (tx) => {
      const number =
        dto.number || (await this.numbering.next('contract', companyId, tx));
      const created = await tx.employmentContract.create({
        data: {
          number,
          confirmation: dto.confirmation ?? 'SIGN',
          type: dto.type ?? 'INDEFINITE',
          status: dto.status ?? 'ACTIVE',
          position: dto.position ?? null,
          nkpdCode: dto.nkpdCode ?? null,
          startDate: new Date(dto.startDate),
          endDate: dto.endDate ? new Date(dto.endDate) : null,
          salary: dto.salary ?? null,
          workingHours: dto.workingHours ?? null,
          probationMonths: dto.probationMonths ?? null,
          content: withNumber(dto.content, 'contract.number', number),
          notes: dto.notes ?? null,
          userId: dto.userId,
          createdById: userId,
          companyId,
        },
      });
      // A contract is between the company and one person
      await this.recipients.add(
        tx,
        companyId,
        'employmentContract',
        created.id,
        [dto.userId],
      );
      return created;
    });

    await this.audit.log(companyId, {
      action: 'CREATE',
      actorId: userId,
      targetUserId: dto.userId,
      entityType: 'employmentContract',
      entityId: contract.id,
      detail: `Трудов договор ${contract.number}`,
    });

    return this.findOne(companyId, contract.id);
  }

  async remove(companyId: string, id: string, actorId?: string) {
    const existing = await this.findOne(companyId, id);
    await this.recipients.assertUnconfirmed(
      companyId,
      'employmentContract',
      id,
      'Документът е потвърден от служител и не може да бъде изтрит',
    );
    await this.prisma.employmentContract.delete({ where: { id } });
    await this.audit.log(companyId, {
      action: 'DELETE',
      actorId: actorId ?? null,
      targetUserId: existing.userId,
      entityType: 'employmentContract',
      entityId: id,
      detail: `Трудов договор ${existing.number}`,
    });
    return { message: 'Трудовият договор е изтрит успешно' };
  }
}
