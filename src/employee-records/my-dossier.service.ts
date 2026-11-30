import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { UploadsService } from '../uploads/uploads.service';
import { EmployeeRecordAuditService } from './employee-record-audit.service';
import {
  RECIPIENT_SELECT,
  withRecipientState,
} from './employee-record-recipients.service';

const FILES = { orderBy: { createdAt: 'desc' as const } };

/**
 * „Моето досие" — непрекъснат и безплатен достъп на служителя до
 * електронните документи в досието му (чл. 14 от наредбата). Всичко тук е
 * двойно скопирано: companyId (тенант) + userId от JWT. A document belongs
 * to the dossier of the people it was issued to, and each of them sees only
 * their own recipient row — never who else received it.
 */
@Injectable()
export class MyDossierService {
  constructor(
    private prisma: PrismaService,
    private uploads: UploadsService,
    private audit: EmployeeRecordAuditService,
  ) {}

  /** Агрегиран изглед на собственото досие. */
  async overview(companyId: string, userId: string) {
    const mine = { some: { userId } };
    const include = {
      files: FILES,
      recipients: { where: { userId }, select: RECIPIENT_SELECT },
    };

    const [contracts, orders, documents, terminations] = await Promise.all([
      this.prisma.employmentContract.findMany({
        where: { companyId, recipients: mine },
        include: {
          ...include,
          annexes: { orderBy: { effectiveDate: 'desc' }, include },
        },
        orderBy: { startDate: 'desc' },
      }),
      this.prisma.employmentOrder.findMany({
        where: { companyId, recipients: mine },
        include,
        orderBy: { date: 'desc' },
      }),
      this.prisma.employeeDocument.findMany({
        where: { companyId, recipients: mine },
        include,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.termination.findMany({
        where: { companyId, recipients: mine },
        include,
        orderBy: { date: 'desc' },
      }),
    ]);

    // Длъжностни характеристики за длъжността по активния договор (справка)
    const position =
      contracts.find((c) => c.status === 'ACTIVE')?.position ||
      contracts[0]?.position ||
      null;
    const jobDescriptions = position
      ? await this.prisma.jobDescription.findMany({
          where: { companyId, position },
          include: { files: FILES },
          orderBy: { version: 'desc' },
        })
      : [];

    await this.audit.log(companyId, {
      action: 'VIEW',
      actorId: userId,
      targetUserId: userId,
      entityType: 'dossier',
      detail: 'Преглед на собственото досие',
    });

    return {
      contracts: contracts.map((c) => ({
        ...withRecipientState('employmentContract', c),
        annexes: c.annexes.map((a) => withRecipientState('employmentAnnex', a)),
      })),
      orders: orders.map((o) => withRecipientState('employmentOrder', o)),
      documents: documents.map((d) =>
        withRecipientState('employeeDocument', d),
      ),
      terminations: terminations.map((t) =>
        withRecipientState('termination', t),
      ),
      jobDescriptions,
      position,
    };
  }

  /**
   * Стрийм на файл от собственото досие. The file is the person's own when
   * they are a recipient of the document it is attached to, or when it is
   * attached to something they submitted. Длъжностните характеристики са
   * per-position и са достъпни за всички служители на компанията.
   */
  async fileStream(companyId: string, fileId: string, userId: string) {
    const mine = { where: { userId }, select: { id: true } };
    const file = await this.prisma.employeeDocumentFile.findFirst({
      where: { id: fileId, companyId },
      include: {
        employmentContract: { select: { recipients: mine } },
        employmentAnnex: { select: { recipients: mine } },
        employmentOrder: { select: { recipients: mine } },
        termination: { select: { recipients: mine } },
        employeeDocument: { select: { recipients: mine } },
        employeeSubmission: { select: { userId: true } },
        jobDescription: { select: { id: true } },
      },
    });
    if (!file) throw new NotFoundException('Файлът не е намерен');

    const document =
      file.employmentContract ??
      file.employmentAnnex ??
      file.employmentOrder ??
      file.termination ??
      file.employeeDocument;
    const allowed =
      Boolean(file.jobDescription) ||
      Boolean(document?.recipients.length) ||
      file.employeeSubmission?.userId === userId;
    // Somebody else's file is reported as missing, not as forbidden
    if (!allowed) throw new NotFoundException('Файлът не е намерен');

    await this.audit.log(companyId, {
      action: 'DOWNLOAD',
      actorId: userId,
      targetUserId: userId,
      entityType: 'file',
      entityId: fileId,
      detail: file.fileName,
    });

    const stream = await this.uploads.getFile(file.fileKey);
    return { ...stream, fileName: file.fileName };
  }
}
