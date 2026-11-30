import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EmployeeRecordNumberingService } from './employee-record-numbering.service';
import { EmployeeRecordAuditService } from './employee-record-audit.service';
import {
  EmployeeRecordRecipientsService,
  RECIPIENT_SELECT,
  withRecipientState,
} from './employee-record-recipients.service';
import { CreateEmploymentOrderDto, UpdateEmploymentOrderDto } from './dto';

/**
 * Orders. One order has one number and one text, whoever it is issued to:
 * a single person (leave, a disciplinary measure) or the whole company
 * (working hours). The people are its recipients.
 */
@Injectable()
export class EmploymentOrdersService {
  constructor(
    private prisma: PrismaService,
    private numbering: EmployeeRecordNumberingService,
    private audit: EmployeeRecordAuditService,
    private recipients: EmployeeRecordRecipientsService,
  ) {}

  private readonly include = {
    files: { orderBy: { createdAt: 'desc' as const } },
    recipients: { select: RECIPIENT_SELECT },
    _count: { select: { files: true } },
  };

  /** With `userId`: only the orders issued to that person */
  async findAll(companyId: string, userId?: string) {
    const data = await this.prisma.employmentOrder.findMany({
      where: {
        companyId,
        ...(userId ? { recipients: { some: { userId } } } : {}),
      },
      include: this.include,
      orderBy: { date: 'desc' },
    });
    return {
      data: data.map((d) => withRecipientState('employmentOrder', d)),
      meta: { total: data.length },
    };
  }

  async findOne(companyId: string, id: string) {
    const order = await this.prisma.employmentOrder.findFirst({
      where: { id, companyId },
      include: this.include,
    });
    if (!order) throw new NotFoundException('Заповедта не е намерена');
    return withRecipientState('employmentOrder', order);
  }

  async create(
    companyId: string,
    userId: string,
    dto: CreateEmploymentOrderDto,
  ) {
    const { order, userIds } = await this.prisma.$transaction(async (tx) => {
      const number =
        dto.number || (await this.numbering.next('order', companyId, tx));
      const created = await tx.employmentOrder.create({
        data: {
          number,
          confirmation: dto.confirmation ?? 'ACKNOWLEDGE',
          type: dto.type ?? 'OTHER',
          date: new Date(dto.date),
          subject: dto.subject,
          content: dto.content ?? null,
          createdById: userId,
          companyId,
        },
      });
      const added = await this.recipients.add(
        tx,
        companyId,
        'employmentOrder',
        created.id,
        dto.userIds,
      );
      return { order: created, userIds: added };
    });

    // One entry per person, so the log of each dossier shows the order
    for (const targetUserId of userIds) {
      await this.audit.log(companyId, {
        action: 'CREATE',
        actorId: userId,
        targetUserId,
        entityType: 'employmentOrder',
        entityId: order.id,
        detail: `Заповед ${order.number}`,
      });
    }

    return this.findOne(companyId, order.id);
  }

  async update(
    companyId: string,
    id: string,
    dto: UpdateEmploymentOrderDto,
    actorId?: string,
  ) {
    const existing = await this.findOne(companyId, id);
    const updated = await this.prisma.employmentOrder.update({
      where: { id },
      data: {
        ...(dto.number !== undefined ? { number: dto.number } : {}),
        ...(dto.type !== undefined ? { type: dto.type } : {}),
        ...(dto.date !== undefined ? { date: new Date(dto.date) } : {}),
        ...(dto.subject !== undefined ? { subject: dto.subject } : {}),
        ...(dto.content !== undefined ? { content: dto.content } : {}),
      },
      include: this.include,
    });
    await this.audit.log(companyId, {
      action: 'UPDATE',
      actorId: actorId ?? null,
      entityType: 'employmentOrder',
      entityId: id,
      detail: `Заповед ${existing.number}`,
    });
    return withRecipientState('employmentOrder', updated);
  }

  async remove(companyId: string, id: string, actorId?: string) {
    const existing = await this.findOne(companyId, id);
    await this.prisma.employmentOrder.delete({ where: { id } });
    await this.audit.log(companyId, {
      action: 'DELETE',
      actorId: actorId ?? null,
      entityType: 'employmentOrder',
      entityId: id,
      detail: `Заповед ${existing.number}`,
    });
    return { message: 'Заповедта е изтрита успешно' };
  }
}
