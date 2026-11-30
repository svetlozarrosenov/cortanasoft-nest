import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EmployeeRecordAuditService } from './employee-record-audit.service';
import {
  EmployeeRecordRecipientsService,
  RECIPIENT_SELECT,
  withRecipientState,
} from './employee-record-recipients.service';
import { CreateEmployeeDocumentDto, UpdateEmployeeDocumentDto } from './dto';

/**
 * Documents without a model of their own: a diploma or a medical certificate
 * of one person, or one document meant for many (internal rules, a
 * declaration everybody has to read). The people are its recipients.
 */
@Injectable()
export class EmployeeDocumentsService {
  constructor(
    private prisma: PrismaService,
    private audit: EmployeeRecordAuditService,
    private recipients: EmployeeRecordRecipientsService,
  ) {}

  private readonly include = {
    files: { orderBy: { createdAt: 'desc' as const } },
    recipients: { select: RECIPIENT_SELECT },
    _count: { select: { files: true } },
  };

  /** With `userId`: only the documents issued to that person */
  async findAll(companyId: string, userId?: string) {
    const data = await this.prisma.employeeDocument.findMany({
      where: {
        companyId,
        ...(userId ? { recipients: { some: { userId } } } : {}),
      },
      include: this.include,
      orderBy: { createdAt: 'desc' },
    });
    return {
      data: data.map((d) => withRecipientState('employeeDocument', d)),
      meta: { total: data.length },
    };
  }

  async findOne(companyId: string, id: string) {
    const doc = await this.prisma.employeeDocument.findFirst({
      where: { id, companyId },
      include: this.include,
    });
    if (!doc) {
      throw new NotFoundException('Документът не е намерен');
    }
    return withRecipientState('employeeDocument', doc);
  }

  async create(
    companyId: string,
    userId: string,
    dto: CreateEmployeeDocumentDto,
  ) {
    const { doc, userIds } = await this.prisma.$transaction(async (tx) => {
      const created = await tx.employeeDocument.create({
        data: {
          confirmation: dto.confirmation ?? 'NONE',
          category: dto.category ?? 'OTHER',
          title: dto.title,
          documentDate: dto.documentDate ? new Date(dto.documentDate) : null,
          notes: dto.notes ?? null,
          createdById: userId,
          companyId,
        },
      });
      const added = await this.recipients.add(
        tx,
        companyId,
        'employeeDocument',
        created.id,
        dto.userIds,
      );
      return { doc: created, userIds: added };
    });

    for (const targetUserId of userIds) {
      await this.audit.log(companyId, {
        action: 'CREATE',
        actorId: userId,
        targetUserId,
        entityType: 'employeeDocument',
        entityId: doc.id,
        detail: doc.title,
      });
    }

    return this.findOne(companyId, doc.id);
  }

  async update(
    companyId: string,
    id: string,
    dto: UpdateEmployeeDocumentDto,
    actorId?: string,
  ) {
    const existing = await this.findOne(companyId, id);
    const updated = await this.prisma.employeeDocument.update({
      where: { id },
      data: {
        ...(dto.category !== undefined ? { category: dto.category } : {}),
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.documentDate !== undefined
          ? {
              documentDate: dto.documentDate
                ? new Date(dto.documentDate)
                : null,
            }
          : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
      },
      include: this.include,
    });
    await this.audit.log(companyId, {
      action: 'UPDATE',
      actorId: actorId ?? null,
      entityType: 'employeeDocument',
      entityId: id,
      detail: existing.title,
    });
    return withRecipientState('employeeDocument', updated);
  }

  async remove(companyId: string, id: string, actorId?: string) {
    const existing = await this.findOne(companyId, id);
    await this.prisma.employeeDocument.delete({ where: { id } });
    await this.audit.log(companyId, {
      action: 'DELETE',
      actorId: actorId ?? null,
      entityType: 'employeeDocument',
      entityId: id,
      detail: existing.title,
    });
    return { message: 'Документът е изтрит успешно' };
  }
}
