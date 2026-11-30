import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  EmployeeRecordRecipientsService,
  DocKind,
  RECIPIENT_SELECT,
  isDocKind,
  withRecipientState,
} from './employee-record-recipients.service';

export type DocumentState = 'PENDING' | 'DONE' | 'DECLINED';

export interface DocumentsQuery {
  kind?: string;
  userId?: string;
  state?: DocumentState;
  from?: string;
  to?: string;
  search?: string;
  page?: number;
  limit?: number;
}

const DETAIL_INCLUDE = {
  files: {
    select: {
      id: true,
      fileKey: true,
      fileName: true,
      kind: true,
      mimeType: true,
    },
  },
  recipients: {
    select: RECIPIENT_SELECT,
    orderBy: { createdAt: 'asc' as const },
  },
};

// The recipient row of a document, whatever its kind
const RECIPIENT_OF = Prisma.sql`COALESCE(r."employmentContractId", r."employmentAnnexId", r."employmentOrderId", r."terminationId", r."employeeDocumentId")`;

/**
 * Every document issued in the company, of all five kinds, as one list —
 * the page HR works from. The kinds live in separate tables, so the page is
 * picked with one UNION query and the rows are then loaded per kind.
 */
@Injectable()
export class EmployeeRecordDocumentsService {
  constructor(
    private prisma: PrismaService,
    private recipients: EmployeeRecordRecipientsService,
  ) {}

  async findAll(companyId: string, query: DocumentsQuery) {
    const page = Math.max(Number(query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(query.limit) || 25, 1), 100);

    const filters: Prisma.Sql[] = [];
    if (query.kind && isDocKind(query.kind)) {
      filters.push(Prisma.sql`d.kind = ${query.kind}`);
    }
    // The columns are timestamps without a zone holding UTC: compare as such,
    // or the session time zone shifts the day
    if (query.from) {
      filters.push(
        Prisma.sql`d.date >= ${new Date(query.from).toISOString()}::timestamp`,
      );
    }
    if (query.to) {
      // The whole last day
      const to = new Date(query.to);
      to.setUTCDate(to.getUTCDate() + 1);
      filters.push(Prisma.sql`d.date < ${to.toISOString()}::timestamp`);
    }
    const search = query.search?.trim();
    if (search) {
      filters.push(Prisma.sql`d.label ILIKE ${`%${search}%`}`);
    }
    if (query.userId) {
      filters.push(
        Prisma.sql`EXISTS (SELECT 1 FROM "employee_record_recipients" r WHERE ${RECIPIENT_OF} = d.id AND r."userId" = ${query.userId})`,
      );
    }
    // The states only make sense for a document that asks for an answer
    const asks = Prisma.sql`d.confirmation <> 'NONE'`;
    // Somebody who left is not waited for: they no longer hold a document open
    const working = Prisma.sql`EXISTS (SELECT 1 FROM "user_companies" uc JOIN "users" u ON u."id" = uc."userId" WHERE uc."userId" = r."userId" AND uc."companyId" = ${companyId} AND u."isActive")`;
    const some = (condition: Prisma.Sql) =>
      Prisma.sql`EXISTS (SELECT 1 FROM "employee_record_recipients" r WHERE ${RECIPIENT_OF} = d.id AND ${condition})`;
    if (query.state === 'PENDING') {
      filters.push(
        asks,
        some(
          Prisma.sql`r."confirmedAt" IS NULL AND r."declinedAt" IS NULL AND ${working}`,
        ),
      );
    } else if (query.state === 'DECLINED') {
      filters.push(
        asks,
        some(
          Prisma.sql`r."declinedAt" IS NOT NULL AND r."confirmedAt" IS NULL`,
        ),
      );
    } else if (query.state === 'DONE') {
      filters.push(
        asks,
        Prisma.sql`NOT EXISTS (SELECT 1 FROM "employee_record_recipients" r WHERE ${RECIPIENT_OF} = d.id AND r."confirmedAt" IS NULL AND ${working})`,
      );
    }
    const where = filters.length
      ? Prisma.sql`WHERE ${Prisma.join(filters, ' AND ')}`
      : Prisma.empty;

    const index = await this.prisma.$queryRaw<
      { kind: DocKind; id: string; total: bigint }[]
    >(Prisma.sql`
      WITH d AS (
        SELECT 'employmentContract'::text AS kind, c."id", c."startDate" AS date, c."createdAt",
               c."confirmation"::text AS confirmation, c."number" || ' ' || COALESCE(c."position", '') AS label
          FROM "employment_contracts" c WHERE c."companyId" = ${companyId}
        UNION ALL
        SELECT 'employmentAnnex', a."id", a."effectiveDate", a."createdAt",
               a."confirmation"::text, a."number" || ' ' || COALESCE(a."reason", '')
          FROM "employment_annexes" a WHERE a."companyId" = ${companyId}
        UNION ALL
        SELECT 'employmentOrder', o."id", o."date", o."createdAt",
               o."confirmation"::text, o."number" || ' ' || o."subject"
          FROM "employment_orders" o WHERE o."companyId" = ${companyId}
        UNION ALL
        SELECT 'termination', t."id", t."date", t."createdAt",
               t."confirmation"::text, t."basis"
          FROM "terminations" t WHERE t."companyId" = ${companyId}
        UNION ALL
        SELECT 'employeeDocument', e."id", COALESCE(e."documentDate", e."createdAt"), e."createdAt",
               e."confirmation"::text, e."title"
          FROM "employee_documents" e WHERE e."companyId" = ${companyId}
      )
      SELECT d.kind, d.id, COUNT(*) OVER() AS total
        FROM d ${where}
       ORDER BY d.date DESC, d."createdAt" DESC
       LIMIT ${limit} OFFSET ${(page - 1) * limit}
    `);

    const total = index.length ? Number(index[0].total) : 0;
    const rows = await this.loadRows(companyId, index);

    return {
      data: rows,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /** Loads the page's documents per kind and returns them in the page order */
  private async loadRows(
    companyId: string,
    index: { kind: DocKind; id: string }[],
  ) {
    const byKind = new Map<DocKind, string[]>();
    for (const row of index) {
      byKind.set(row.kind, [...(byKind.get(row.kind) ?? []), row.id]);
    }

    const loaded = new Map<string, ReturnType<typeof this.toRow>>();
    for (const [kind, ids] of byKind) {
      const docs = await (this.prisma[kind] as any).findMany({
        where: { companyId, id: { in: ids } },
        include: DETAIL_INCLUDE,
      });
      for (const doc of docs) loaded.set(doc.id, this.toRow(kind, doc));
    }

    const rows = index
      .map((row) => loaded.get(row.id))
      .filter((row): row is NonNullable<typeof row> => Boolean(row));

    // Names of the people on the page, and who of them still works here
    const userIds = [
      ...new Set(rows.flatMap((r) => r.recipients.map((x) => x.userId))),
    ];
    const [users, working] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, firstName: true, lastName: true },
      }),
      this.recipients.workingHere(companyId, userIds),
    ]);
    const names = new Map(users.map((u) => [u.id, u]));

    return rows.map((row) => {
      const recipients = row.recipients.map((r) => ({
        ...r,
        // The account may be gone: fall back to the name kept at issue
        user:
          names.get(r.userId) ??
          (r.userName
            ? { id: r.userId, firstName: r.userName, lastName: '' }
            : null),
        // No longer in the company (or the account is closed)
        left: !working.has(r.userId),
      }));
      // Somebody who left without confirming is not waited for any more
      const counted = recipients.filter((r) => !r.left || r.confirmedAt);
      return {
        ...row,
        recipients,
        counts: {
          total: counted.length,
          notified: counted.filter((r) => r.notifiedAt).length,
          confirmed: counted.filter((r) => r.confirmedAt).length,
          declined: counted.filter((r) => r.declinedAt && !r.confirmedAt)
            .length,
          left: recipients.length - counted.length,
        },
      };
    });
  }

  /**
   * People who are no longer in the company but have documents here. Their
   * dossiers are kept, so they have to stay reachable.
   */
  async formerPeople(companyId: string) {
    const rows = await this.prisma.employeeRecordRecipient.findMany({
      where: { companyId },
      select: { userId: true, userName: true },
      orderBy: { createdAt: 'desc' },
    });
    // The name kept with the newest document of each person
    const kept = new Map<string, string>();
    for (const r of rows) {
      if (r.userName && !kept.has(r.userId)) kept.set(r.userId, r.userName);
    }
    const userIds = [...new Set(rows.map((r) => r.userId))];
    const members = await this.prisma.userCompany.findMany({
      where: { companyId, userId: { in: userIds } },
      select: { userId: true },
    });
    const still = new Set(members.map((m) => m.userId));
    const gone = userIds.filter((id) => !still.has(id));
    const users = await this.prisma.user.findMany({
      where: { id: { in: gone } },
      select: { id: true, firstName: true, lastName: true },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    });
    const known = new Set(users.map((u) => u.id));
    return {
      data: [
        ...users,
        // The account itself was deleted: the name kept with the documents
        ...gone
          .filter((id) => !known.has(id))
          .map((id) => ({
            id,
            firstName: kept.get(id) ?? '—',
            lastName: '',
          })),
      ],
    };
  }

  /** One document of any kind in the shape of a list row */
  private toRow(kind: DocKind, raw: any) {
    const doc = withRecipientState(kind, raw);
    const date =
      kind === 'employmentContract'
        ? raw.startDate
        : kind === 'employmentAnnex'
          ? raw.effectiveDate
          : kind === 'employeeDocument'
            ? (raw.documentDate ?? raw.createdAt)
            : raw.date;
    const title =
      kind === 'employmentContract'
        ? raw.position
        : kind === 'employmentAnnex'
          ? raw.reason
          : kind === 'employmentOrder'
            ? raw.subject
            : kind === 'termination'
              ? raw.basis
              : raw.title;
    const recipients = doc.recipients;
    return {
      kind,
      id: raw.id as string,
      number: (raw.number ?? null) as string | null,
      title: (title ?? null) as string | null,
      // Contract type, order type or document category — for the label
      subtype: (raw.type ?? raw.category ?? null) as string | null,
      date: date as Date,
      createdAt: raw.createdAt as Date,
      confirmation: raw.confirmation as string,
      filesCount: (raw.files?.length ?? 0) as number,
      // The PDF made from a template when the document was issued
      pdfFileId: ((raw.files ?? []).find(
        (f: { kind: string; mimeType: string }) =>
          f.kind === 'ORIGINAL' && f.mimeType === 'application/pdf',
      )?.id ?? null) as string | null,
      recipients,
    };
  }
}
