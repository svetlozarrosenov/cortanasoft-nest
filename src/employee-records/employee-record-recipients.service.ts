import { createHash } from 'crypto';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EmployeeRecordConfirmation, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EmployeeRecordAuditService } from './employee-record-audit.service';

/**
 * The kinds of document a person can be a recipient of. The key is both the
 * Prisma model and the `entityType` used in the routes; `fk` is the column of
 * the recipient row that points at the document.
 */
export const DOC_KINDS = {
  employmentContract: {
    fk: 'employmentContractId',
    label: 'трудов договор',
    hashed: [
      'number',
      'type',
      'position',
      'nkpdCode',
      'startDate',
      'endDate',
      'salary',
      'workingHours',
      'probationMonths',
      'content',
    ],
  },
  employmentAnnex: {
    fk: 'employmentAnnexId',
    label: 'допълнително споразумение',
    hashed: [
      'number',
      'effectiveDate',
      'reason',
      'newSalary',
      'newPosition',
      'newWorkingHours',
      'newEndDate',
    ],
  },
  employmentOrder: {
    fk: 'employmentOrderId',
    label: 'заповед',
    hashed: ['number', 'type', 'date', 'subject', 'content'],
  },
  termination: {
    fk: 'terminationId',
    label: 'прекратяване',
    hashed: ['basis', 'date', 'noticeServedAt', 'compensation'],
  },
  employeeDocument: {
    fk: 'employeeDocumentId',
    label: 'документ',
    hashed: ['category', 'title', 'documentDate'],
  },
} as const;

export type DocKind = keyof typeof DOC_KINDS;

export const isDocKind = (value: string): value is DocKind =>
  Object.prototype.hasOwnProperty.call(DOC_KINDS, value);

/** What a recipient row carries to the client */
export const RECIPIENT_SELECT = {
  id: true,
  userId: true,
  userName: true,
  notifiedAt: true,
  openedAt: true,
  confirmedAt: true,
  confirmedById: true,
  confirmedHash: true,
  signatureType: true,
  declinedAt: true,
  declineReason: true,
} satisfies Prisma.EmployeeRecordRecipientSelect;

type RecipientRow = Prisma.EmployeeRecordRecipientGetPayload<{
  select: typeof RECIPIENT_SELECT;
}>;

interface HashableDoc {
  files?: { fileKey: string }[];
  recipients?: RecipientRow[];
  [field: string]: unknown;
}

const normalise = (value: unknown): string | null => {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return value.toISOString();
  // Decimals and numbers alike: "1500.00" and 1500 are the same amount
  if (typeof value === 'object' || typeof value === 'number') {
    const n = Number(String(value));
    return Number.isFinite(n) ? String(n) : String(value);
  }
  return String(value);
};

/**
 * Fingerprint of a document: the fields a person reads and the files attached
 * to it. Stored on the recipient at confirmation as the record of what was
 * confirmed. An issued document is never edited, and once somebody has
 * confirmed it neither the document nor its files can change.
 */
export function documentHash(kind: DocKind, doc: HashableDoc): string {
  const fields = DOC_KINDS[kind].hashed.map((f) => [f, normalise(doc[f])]);
  const files = (doc.files ?? []).map((f) => f.fileKey).sort();
  return createHash('sha256')
    .update(JSON.stringify({ kind, fields, files }))
    .digest('hex');
}

/** Adds the fingerprint of the document as it stands */
export function withRecipientState<T extends HashableDoc>(
  kind: DocKind,
  doc: T,
): T & { contentHash: string } {
  return { ...doc, contentHash: documentHash(kind, doc) };
}

interface Actor {
  id: string;
  email?: string;
}

interface LoadedDoc extends HashableDoc {
  id: string;
  confirmation: EmployeeRecordConfirmation;
  createdById: string | null;
  number?: string;
  subject?: string;
  title?: string;
  basis?: string;
  recipients: RecipientRow[];
}

/**
 * Who a document is issued to and what each of them did with it. Every kind
 * of document goes through here: a contract has one recipient, an order or a
 * briefing may have a hundred — the mechanism is the same.
 */
@Injectable()
export class EmployeeRecordRecipientsService {
  constructor(
    private prisma: PrismaService,
    private audit: EmployeeRecordAuditService,
  ) {}

  private kind(entityType: string): DocKind {
    if (!isDocKind(entityType)) {
      throw new BadRequestException(
        `Невалиден тип: ${entityType}. Позволени: ${Object.keys(DOC_KINDS).join(', ')}`,
      );
    }
    return entityType;
  }

  private async load(kind: DocKind, companyId: string, id: string) {
    const doc = await (this.prisma[kind] as any).findFirst({
      where: { id, companyId },
      include: {
        files: { select: { fileKey: true } },
        recipients: { select: RECIPIENT_SELECT },
      },
    });
    if (!doc) throw new NotFoundException('Документът не е намерен');
    return doc as LoadedDoc;
  }

  private docLabel(kind: DocKind, doc: LoadedDoc) {
    const name = doc.number || doc.title || doc.subject || '';
    return `${DOC_KINDS[kind].label}${name ? ` ${name}` : ''}`;
  }

  /**
   * Puts people on a document. Everyone must belong to the company; people
   * already on it are left as they are.
   */
  async add(
    tx: Prisma.TransactionClient,
    companyId: string,
    kind: DocKind,
    docId: string,
    userIds: string[],
  ) {
    const unique = [...new Set(userIds.filter(Boolean))];
    if (unique.length === 0) {
      throw new BadRequestException('Няма избрани получатели');
    }
    const members = await tx.userCompany.findMany({
      where: { companyId, userId: { in: unique } },
      select: {
        userId: true,
        user: { select: { firstName: true, lastName: true } },
      },
    });
    if (members.length !== unique.length) {
      throw new NotFoundException('Служителят не е намерен в компанията');
    }
    await tx.employeeRecordRecipient.createMany({
      data: members.map((m) => ({
        companyId,
        userId: m.userId,
        // Kept with the document: the account may be deleted one day
        userName: `${m.user.firstName} ${m.user.lastName}`.trim(),
        [DOC_KINDS[kind].fk]: docId,
      })),
      skipDuplicates: true,
    });
    return unique;
  }

  /** Which of these people are members of the company with an active account */
  async workingHere(companyId: string, userIds: string[]) {
    if (userIds.length === 0) return new Set<string>();
    const members = await this.prisma.userCompany.findMany({
      where: { companyId, userId: { in: userIds }, user: { isActive: true } },
      select: { userId: true },
    });
    return new Set(members.map((m) => m.userId));
  }

  /**
   * Refuses when somebody has confirmed the document (read, signed, or served
   * on paper): from then on it is evidence. A contract also stands for its
   * annexes, which are deleted together with it.
   */
  async assertUnconfirmed(
    companyId: string,
    kind: DocKind,
    docId: string,
    message: string,
  ) {
    const confirmed = await this.prisma.employeeRecordRecipient.count({
      where: {
        companyId,
        confirmedAt: { not: null },
        OR: [
          { [DOC_KINDS[kind].fk]: docId },
          ...(kind === 'employmentContract'
            ? [{ employmentAnnex: { contractId: docId } }]
            : []),
        ],
      },
    });
    if (confirmed > 0) throw new BadRequestException(message);
  }

  private own(doc: LoadedDoc, userId: string) {
    const mine = doc.recipients.find((r) => r.userId === userId);
    // Not a recipient: the document does not exist for this person
    if (!mine) throw new NotFoundException('Документът не е намерен');
    return mine;
  }

  /** The employee opened the document in "My dossier" (first time only) */
  async open(
    companyId: string,
    entityType: string,
    id: string,
    userId: string,
  ) {
    const kind = this.kind(entityType);
    const doc = await this.load(kind, companyId, id);
    const mine = this.own(doc, userId);
    if (!mine.openedAt) {
      await this.prisma.employeeRecordRecipient.update({
        where: { id: mine.id },
        data: { openedAt: new Date() },
      });
    }
    return { success: true };
  }

  /**
   * The employee confirms the document as it stands now: "I have read this",
   * or a signature when the document asks for one. Signing in the app is a
   * simple electronic signature — who, when, and the fingerprint of what was
   * signed.
   */
  async confirm(
    companyId: string,
    entityType: string,
    id: string,
    actor: Actor,
  ) {
    const kind = this.kind(entityType);
    const doc = await this.load(kind, companyId, id);
    const mine = this.own(doc, actor.id);
    const hash = documentHash(kind, doc);
    if (mine.confirmedAt) {
      throw new BadRequestException('Документът вече е потвърден');
    }

    const signed = doc.confirmation === 'SIGN';
    const now = new Date();
    await this.prisma.employeeRecordRecipient.update({
      where: { id: mine.id },
      data: {
        openedAt: mine.openedAt ?? now,
        confirmedAt: now,
        confirmedById: actor.id,
        confirmedHash: hash,
        signatureType: signed ? 'SES' : 'NONE',
        declinedAt: null,
        declineReason: null,
      },
    });

    await this.audit.log(companyId, {
      action: signed ? 'SIGN' : 'CONFIRM_DELIVERY',
      actorId: actor.id,
      actorEmail: actor.email ?? null,
      targetUserId: actor.id,
      entityType: kind,
      entityId: id,
      detail: `${this.docLabel(kind, doc)} — ${
        signed ? 'подписан в приложението (SES)' : 'потвърдено от служителя'
      } · ${hash.slice(0, 12)}`,
    });

    return { success: true };
  }

  /** The employee refuses to confirm; the person who issued it is told */
  async decline(
    companyId: string,
    entityType: string,
    id: string,
    actor: Actor,
    reason?: string,
  ) {
    const kind = this.kind(entityType);
    const doc = await this.load(kind, companyId, id);
    const mine = this.own(doc, actor.id);
    if (mine.confirmedAt) {
      throw new BadRequestException('Документът вече е потвърден');
    }

    await this.prisma.employeeRecordRecipient.update({
      where: { id: mine.id },
      data: { declinedAt: new Date(), declineReason: reason?.trim() || null },
    });

    const label = this.docLabel(kind, doc);
    await this.audit.log(companyId, {
      action: 'SIGN_DECLINE',
      actorId: actor.id,
      actorEmail: actor.email ?? null,
      targetUserId: actor.id,
      entityType: kind,
      entityId: id,
      detail: `${label}${reason ? ` — ${reason}` : ''}`,
    });

    return { success: true };
  }

  /**
   * HR marks one recipient as served by hand (on paper). No signature is
   * recorded — the signed paper is the proof, this is only the note.
   */
  async confirmOnPaper(
    companyId: string,
    entityType: string,
    id: string,
    userId: string,
    actor: Actor,
  ) {
    const kind = this.kind(entityType);
    const doc = await this.load(kind, companyId, id);
    const target = this.own(doc, userId);
    if (target.confirmedAt) {
      throw new BadRequestException('Документът вече е потвърден');
    }

    await this.prisma.employeeRecordRecipient.update({
      where: { id: target.id },
      data: {
        confirmedAt: new Date(),
        confirmedById: actor.id,
        confirmedHash: documentHash(kind, doc),
        signatureType: 'NONE',
        declinedAt: null,
        declineReason: null,
      },
    });

    await this.audit.log(companyId, {
      action: 'CONFIRM_DELIVERY',
      actorId: actor.id,
      actorEmail: actor.email ?? null,
      targetUserId: userId,
      entityType: kind,
      entityId: id,
      detail: `${this.docLabel(kind, doc)} — отбелязано ръчно от HR (връчено на хартия)`,
    });

    return { success: true };
  }
}
