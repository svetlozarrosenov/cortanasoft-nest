import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';
import { checkPermission } from '../common/guards/permissions.guard';
import { RolePermissions } from '../common/config/permissions.config';
import {
  ALL_SCOPE,
  HrScopeService,
  inScope,
  scopeWhere,
} from '../common/hr-scope/hr-scope.service';
import type { HrScope } from '../common/hr-scope/hr-scope.service';
import {
  DEFAULT_QUESTIONS,
  DEFAULT_SCALE,
  DEFAULT_TEMPLATE_NAME,
} from './review-defaults';
import type {
  ReviewAnswers,
  ReviewQuestion,
  ScalePoint,
} from './review-defaults';
import {
  AcknowledgeDto,
  AddParticipantsDto,
  CreateCycleDto,
  SaveManagerDto,
  SaveSelfDto,
  SaveTemplateDto,
  UpdateCycleDto,
} from './dto';

/** Who is asking, and what they may do with reviews in general */
export interface ReviewViewer {
  userId: string;
  /** hr.performance view — runs the cycles, sees every review in scope */
  hrView: boolean;
  /** hr.performance edit */
  hrEdit: boolean;
  scope: HrScope;
}

type Role = 'reviewee' | 'reviewer' | 'hr';

/** Where a review stands, in the order things happen */
export type ReviewStage =
  | 'SELF' // waiting for the self-assessment
  | 'MANAGER' // waiting for the manager's assessment
  | 'TO_SHARE' // written, not yet shown to the employee
  | 'SHARED' // shown, waiting for acknowledgement
  | 'DONE';

const PERSON = { select: { id: true, firstName: true, lastName: true } } as const;

const REVIEW_INCLUDE = {
  user: PERSON,
  reviewer: PERSON,
  cycle: true,
} satisfies Prisma.PerformanceReviewInclude;

type ReviewRow = Prisma.PerformanceReviewGetPayload<{
  include: typeof REVIEW_INCLUDE;
}>;

const dayKey = (d: string) => new Date(d.slice(0, 10) + 'T00:00:00.000Z');

export function stageOf(r: {
  selfSubmittedAt: Date | null;
  managerSubmittedAt: Date | null;
  sharedAt: Date | null;
  acknowledgedAt: Date | null;
  cycle: { includeSelf: boolean; requireAck: boolean };
}): ReviewStage {
  if (r.acknowledgedAt) return 'DONE';
  if (r.sharedAt) return r.cycle.requireAck ? 'SHARED' : 'DONE';
  if (r.managerSubmittedAt) return 'TO_SHARE';
  if (r.cycle.includeSelf && !r.selfSubmittedAt) return 'SELF';
  return 'MANAGER';
}

@Injectable()
export class PerformanceService {
  constructor(
    private prisma: PrismaService,
    private push: PushNotificationsService,
    private hrScope: HrScopeService,
  ) {}

  async viewer(
    companyId: string,
    userId: string,
    scope: HrScope,
  ): Promise<ReviewViewer> {
    const uc = await this.prisma.userCompany.findFirst({
      where: { companyId, userId },
      select: { role: { select: { permissions: true } } },
    });
    const perms = uc?.role?.permissions as unknown as RolePermissions;
    return {
      userId,
      hrView: checkPermission(perms, 'hr', 'performance', 'view'),
      hrEdit: checkPermission(perms, 'hr', 'performance', 'edit'),
      scope,
    };
  }

  // ==================== Templates ====================

  /** The company's templates; the first read creates the standard one */
  async listTemplates(companyId: string) {
    const existing = await this.prisma.reviewTemplate.findMany({
      where: { companyId },
      orderBy: { createdAt: 'asc' },
    });
    if (existing.length > 0) return existing;
    const created = await this.prisma.reviewTemplate.create({
      data: {
        companyId,
        name: DEFAULT_TEMPLATE_NAME,
        questions: DEFAULT_QUESTIONS as unknown as Prisma.InputJsonValue,
        scale: DEFAULT_SCALE as unknown as Prisma.InputJsonValue,
      },
    });
    return [created];
  }

  private checkTemplate(dto: SaveTemplateDto) {
    const ids = dto.questions.map((q) => q.id);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException('Въпросите трябва да са с различни кодове');
    }
    const values = dto.scale.map((s) => s.value);
    const expected = values.map((_, i) => i + 1);
    if (values.join() !== expected.join()) {
      throw new BadRequestException(
        'Скалата трябва да е от 1 нагоре без пропуски',
      );
    }
  }

  async createTemplate(companyId: string, dto: SaveTemplateDto) {
    this.checkTemplate(dto);
    return this.prisma.reviewTemplate.create({
      data: {
        companyId,
        name: dto.name.trim(),
        description: dto.description?.trim() || null,
        questions: dto.questions as unknown as Prisma.InputJsonValue,
        scale: dto.scale as unknown as Prisma.InputJsonValue,
      },
    });
  }

  async updateTemplate(companyId: string, id: string, dto: SaveTemplateDto) {
    this.checkTemplate(dto);
    const found = await this.prisma.reviewTemplate.findFirst({
      where: { id, companyId },
      select: { id: true },
    });
    if (!found) throw new NotFoundException('Шаблонът не е намерен');
    // Cycles keep their own snapshot, so running cycles are not touched
    return this.prisma.reviewTemplate.update({
      where: { id },
      data: {
        name: dto.name.trim(),
        description: dto.description?.trim() || null,
        questions: dto.questions as unknown as Prisma.InputJsonValue,
        scale: dto.scale as unknown as Prisma.InputJsonValue,
      },
    });
  }

  async removeTemplate(companyId: string, id: string) {
    const found = await this.prisma.reviewTemplate.findFirst({
      where: { id, companyId },
      select: { id: true },
    });
    if (!found) throw new NotFoundException('Шаблонът не е намерен');
    await this.prisma.reviewTemplate.delete({ where: { id } });
    return { success: true };
  }

  // ==================== Cycles ====================

  private progressOf(reviews: Parameters<typeof stageOf>[0][]) {
    const stages = reviews.map(stageOf);
    return {
      total: reviews.length,
      selfDone: reviews.filter((r) => !!r.selfSubmittedAt).length,
      managerDone: reviews.filter((r) => !!r.managerSubmittedAt).length,
      shared: reviews.filter((r) => !!r.sharedAt).length,
      done: stages.filter((s) => s === 'DONE').length,
    };
  }

  async listCycles(companyId: string, scope: HrScope) {
    const cycles = await this.prisma.reviewCycle.findMany({
      where: { companyId },
      orderBy: { periodEnd: 'desc' },
      include: {
        reviews: {
          where: scopeWhere(scope),
          select: {
            selfSubmittedAt: true,
            managerSubmittedAt: true,
            sharedAt: true,
            acknowledgedAt: true,
          },
        },
      },
    });
    return cycles.map(({ reviews, questions: _q, scale: _s, ...cycle }) => ({
      ...cycle,
      progress: this.progressOf(reviews.map((r) => ({ ...r, cycle }))),
    }));
  }

  /** One cycle with every review in the viewer's scope — the HR dashboard */
  async getCycle(companyId: string, id: string, scope: HrScope) {
    const cycle = await this.prisma.reviewCycle.findFirst({
      where: { id, companyId },
    });
    if (!cycle) throw new NotFoundException('Цикълът не е намерен');
    const reviews = await this.prisma.performanceReview.findMany({
      where: { cycleId: id, ...scopeWhere(scope) },
      select: {
        id: true,
        userId: true,
        reviewerId: true,
        finalRating: true,
        selfRating: true,
        selfSubmittedAt: true,
        managerSubmittedAt: true,
        sharedAt: true,
        acknowledgedAt: true,
        user: PERSON,
        reviewer: PERSON,
      },
      orderBy: [{ user: { firstName: 'asc' } }, { user: { lastName: 'asc' } }],
    });
    const rows = reviews.map((r) => ({ ...r, stage: stageOf({ ...r, cycle }) }));
    // How the final ratings spread — only once they exist
    const distribution: Record<number, number> = {};
    for (const r of rows) {
      if (r.managerSubmittedAt && r.finalRating != null) {
        distribution[r.finalRating] = (distribution[r.finalRating] ?? 0) + 1;
      }
    }
    return {
      ...cycle,
      progress: this.progressOf(rows.map((r) => ({ ...r, cycle }))),
      distribution,
      reviews: rows,
    };
  }

  /** Direct manager of each person, from the org chart (active managers only) */
  private async managersOf(companyId: string, userIds: string[]) {
    const tree = await this.hrScope.loadTree(companyId);
    const out = new Map<string, string | null>();
    for (const id of userIds) {
      const above = this.hrScope
        .managersAbove(tree, id)
        .find((m) => tree.byUser.get(m)?.active);
      out.set(id, above ?? null);
    }
    return out;
  }

  private async assertMembers(companyId: string, userIds: string[]) {
    const unique = [...new Set(userIds)];
    const found = await this.prisma.userCompany.count({
      where: { companyId, userId: { in: unique } },
    });
    if (found !== unique.length) {
      throw new BadRequestException('Служителят не е част от компанията');
    }
    return unique;
  }

  /**
   * A cycle is created as a draft together with its reviews, so HR can check
   * who reviews whom before anyone is notified.
   */
  async createCycle(
    companyId: string,
    actorId: string,
    dto: CreateCycleDto,
    scope: HrScope,
  ) {
    const periodStart = dayKey(dto.periodStart);
    const periodEnd = dayKey(dto.periodEnd);
    if (periodEnd < periodStart) {
      throw new BadRequestException('Краят на периода е преди началото');
    }
    const template = await this.prisma.reviewTemplate.findFirst({
      where: { id: dto.templateId, companyId },
    });
    if (!template) throw new NotFoundException('Шаблонът не е намерен');

    const participants = await this.assertMembers(
      companyId,
      dto.participantIds,
    );
    if (participants.some((id) => !inScope(scope, id))) {
      throw new BadRequestException('Служителят не е част от компанията');
    }
    const overrides = dto.reviewers ?? {};
    await this.assertMembers(companyId, Object.values(overrides));
    const managers = await this.managersOf(companyId, participants);

    return this.prisma.reviewCycle.create({
      data: {
        companyId,
        createdById: actorId,
        name: dto.name.trim(),
        periodStart,
        periodEnd,
        selfDueAt: dto.selfDueAt ? dayKey(dto.selfDueAt) : null,
        managerDueAt: dto.managerDueAt ? dayKey(dto.managerDueAt) : null,
        includeSelf: dto.includeSelf ?? true,
        useRating: dto.useRating ?? true,
        requireAck: dto.requireAck ?? true,
        questions: template.questions as Prisma.InputJsonValue,
        scale: template.scale as Prisma.InputJsonValue,
        reviews: {
          create: participants.map((userId) => {
            const reviewerId = overrides[userId] ?? managers.get(userId) ?? null;
            return {
              companyId,
              userId,
              // Nobody writes their own manager assessment
              reviewerId: reviewerId === userId ? null : reviewerId,
            };
          }),
        },
      },
    });
  }

  private async cycleOf(companyId: string, id: string) {
    const cycle = await this.prisma.reviewCycle.findFirst({
      where: { id, companyId },
    });
    if (!cycle) throw new NotFoundException('Цикълът не е намерен');
    return cycle;
  }

  async updateCycle(companyId: string, id: string, dto: UpdateCycleDto) {
    const cycle = await this.cycleOf(companyId, id);
    if (cycle.status === 'CLOSED') {
      throw new BadRequestException('Цикълът е приключен');
    }
    // Deadlines are soft and stay editable while the cycle runs — plans slip
    return this.prisma.reviewCycle.update({
      where: { id },
      data: {
        ...(dto.name !== undefined && { name: dto.name.trim() }),
        ...(dto.selfDueAt !== undefined && {
          selfDueAt: dto.selfDueAt ? dayKey(dto.selfDueAt) : null,
        }),
        ...(dto.managerDueAt !== undefined && {
          managerDueAt: dto.managerDueAt ? dayKey(dto.managerDueAt) : null,
        }),
      },
    });
  }

  /** Launch: from now on people see their tasks and get notified */
  async launchCycle(companyId: string, id: string) {
    const cycle = await this.cycleOf(companyId, id);
    if (cycle.status !== 'DRAFT') {
      throw new BadRequestException('Цикълът вече е пуснат');
    }
    const reviews = await this.prisma.performanceReview.findMany({
      where: { cycleId: id },
      select: { userId: true, reviewerId: true },
    });
    if (reviews.length === 0) {
      throw new BadRequestException('Цикълът няма участници');
    }
    const orphans = reviews.filter((r) => !r.reviewerId).length;
    if (orphans > 0) {
      throw new BadRequestException(
        `${orphans} участници нямат оценяващ. Изберете оценяващ за всеки, преди да пуснете цикъла.`,
      );
    }
    const updated = await this.prisma.reviewCycle.update({
      where: { id },
      data: { status: 'ACTIVE', launchedAt: new Date() },
    });

    const url = `/dashboard/${companyId}/hr/performance/my`;
    if (cycle.includeSelf) {
      await this.push.sendToUsers(
        reviews.map((r) => r.userId),
        {
          title: 'Нова оценка на представянето',
          body: `„${cycle.name}“: попълнете самооценката си.`,
          url,
          tag: `review-cycle-${id}`,
        },
      );
    }
    await this.push.sendToUsers(
      [...new Set(reviews.map((r) => r.reviewerId!))],
      {
        title: 'Оценки на екипа',
        body: `„${cycle.name}“: имате оценки за попълване.`,
        url,
        tag: `review-cycle-team-${id}`,
      },
    );
    return updated;
  }

  async closeCycle(companyId: string, id: string) {
    const cycle = await this.cycleOf(companyId, id);
    if (cycle.status !== 'ACTIVE') {
      throw new BadRequestException('Само пуснат цикъл може да се приключи');
    }
    return this.prisma.reviewCycle.update({
      where: { id },
      data: { status: 'CLOSED', closedAt: new Date() },
    });
  }

  async reopenCycle(companyId: string, id: string) {
    const cycle = await this.cycleOf(companyId, id);
    if (cycle.status !== 'CLOSED') {
      throw new BadRequestException('Цикълът не е приключен');
    }
    return this.prisma.reviewCycle.update({
      where: { id },
      data: { status: 'ACTIVE', closedAt: null },
    });
  }

  /** Only a draft is deleted outright — a launched cycle holds people's work */
  async removeCycle(companyId: string, id: string) {
    const cycle = await this.cycleOf(companyId, id);
    if (cycle.status !== 'DRAFT') {
      throw new BadRequestException(
        'Пуснат цикъл не се изтрива — приключете го.',
      );
    }
    await this.prisma.reviewCycle.delete({ where: { id } });
    return { success: true };
  }

  async addParticipants(
    companyId: string,
    id: string,
    dto: AddParticipantsDto,
    scope: HrScope,
  ) {
    const cycle = await this.cycleOf(companyId, id);
    if (cycle.status === 'CLOSED') {
      throw new BadRequestException('Цикълът е приключен');
    }
    const ids = await this.assertMembers(companyId, dto.userIds);
    if (ids.some((u) => !inScope(scope, u))) {
      throw new BadRequestException('Служителят не е част от компанията');
    }
    const existing = await this.prisma.performanceReview.findMany({
      where: { cycleId: id, userId: { in: ids } },
      select: { userId: true },
    });
    const have = new Set(existing.map((e) => e.userId));
    const fresh = ids.filter((u) => !have.has(u));
    const managers = await this.managersOf(companyId, fresh);
    await this.prisma.performanceReview.createMany({
      data: fresh.map((userId) => ({
        companyId,
        cycleId: id,
        userId,
        reviewerId: managers.get(userId) ?? null,
      })),
    });
    return { added: fresh.length, skipped: ids.length - fresh.length };
  }

  // ==================== Reviews ====================

  private async reviewOf(companyId: string, id: string): Promise<ReviewRow> {
    const review = await this.prisma.performanceReview.findFirst({
      where: { id, companyId },
      include: REVIEW_INCLUDE,
    });
    if (!review) throw new NotFoundException('Оценката не е намерена');
    return review;
  }

  /**
   * What the viewer is to this review. One's own review is always seen as
   * the employee sees it — an HR person does not get to read their manager's
   * unshared assessment of themselves.
   */
  private roleIn(review: ReviewRow, viewer: ReviewViewer): Role | null {
    if (review.userId === viewer.userId) return 'reviewee';
    if (review.reviewerId === viewer.userId) return 'reviewer';
    if (viewer.hrView && inScope(viewer.scope, review.userId)) return 'hr';
    return null;
  }

  private requireRole(review: ReviewRow, viewer: ReviewViewer): Role {
    const role = this.roleIn(review, viewer);
    // A draft cycle is not visible to its participants yet
    if (!role || (review.cycle.status === 'DRAFT' && role !== 'hr')) {
      throw new NotFoundException('Оценката не е намерена');
    }
    return role;
  }

  /**
   * The review as this viewer is allowed to see it. The person being reviewed
   * reads the assessment but is not told who wrote it: that is known to the
   * reviewer and to those with the right to the page where reviewers are
   * assigned (hr.performance) — `knowsReviewer`.
   */
  private present(review: ReviewRow, role: Role, knowsReviewer = true) {
    const { cycle, privateNote, managerAnswers, selfAnswers, ...rest } = review;
    const namesReviewer = role !== 'reviewee' || knowsReviewer;
    const shared = !!review.sharedAt;
    // The manager reads the self-assessment once it is handed in (or when
    // the cycle has none); the employee reads the manager's once it is shared
    const seesSelf = role !== 'reviewer' || !!review.selfSubmittedAt;
    const seesManager = role !== 'reviewee' || shared;
    return {
      ...rest,
      reviewerId: namesReviewer ? review.reviewerId : null,
      reviewer: namesReviewer ? review.reviewer : null,
      role,
      stage: stageOf(review),
      selfAnswers: seesSelf ? selfAnswers : {},
      selfRating: seesSelf ? review.selfRating : null,
      managerAnswers: seesManager ? managerAnswers : {},
      finalRating: seesManager ? review.finalRating : null,
      // Never shown to the employee
      privateNote: role === 'reviewee' ? null : privateNote,
      cycle: {
        id: cycle.id,
        name: cycle.name,
        status: cycle.status,
        periodStart: cycle.periodStart,
        periodEnd: cycle.periodEnd,
        selfDueAt: cycle.selfDueAt,
        managerDueAt: cycle.managerDueAt,
        includeSelf: cycle.includeSelf,
        useRating: cycle.useRating,
        requireAck: cycle.requireAck,
        questions: cycle.questions,
        scale: cycle.scale,
      },
    };
  }

  async getReview(companyId: string, id: string, viewer: ReviewViewer) {
    const review = await this.reviewOf(companyId, id);
    return this.present(
      review,
      this.requireRole(review, viewer),
      viewer.hrView,
    );
  }

  /** Everything waiting for me, my team's reviews, and my past reviews */
  async mine(companyId: string, userId: string) {
    const rows = await this.prisma.performanceReview.findMany({
      where: {
        companyId,
        cycle: { status: { not: 'DRAFT' } },
        OR: [{ userId }, { reviewerId: userId }],
      },
      include: REVIEW_INCLUDE,
      orderBy: { cycle: { periodEnd: 'desc' } },
    });
    const { hrView } = await this.viewer(companyId, userId, ALL_SCOPE);
    const brief = (r: ReviewRow, role: Role) => {
      const p = this.present(r, role, hrView);
      return {
        id: p.id,
        role,
        stage: p.stage,
        user: p.user,
        reviewer: p.reviewer,
        finalRating: p.finalRating,
        selfSubmittedAt: p.selfSubmittedAt,
        managerSubmittedAt: p.managerSubmittedAt,
        sharedAt: p.sharedAt,
        acknowledgedAt: p.acknowledgedAt,
        cycle: {
          id: p.cycle.id,
          name: p.cycle.name,
          status: p.cycle.status,
          periodStart: p.cycle.periodStart,
          periodEnd: p.cycle.periodEnd,
          selfDueAt: p.cycle.selfDueAt,
          managerDueAt: p.cycle.managerDueAt,
          includeSelf: p.cycle.includeSelf,
          scale: p.cycle.scale,
        },
      };
    };
    return {
      own: rows.filter((r) => r.userId === userId).map((r) => brief(r, 'reviewee')),
      team: rows
        .filter((r) => r.reviewerId === userId && r.userId !== userId)
        .map((r) => brief(r, 'reviewer')),
    };
  }

  private assertActive(review: ReviewRow) {
    if (review.cycle.status !== 'ACTIVE') {
      throw new BadRequestException(
        review.cycle.status === 'CLOSED'
          ? 'Цикълът е приключен'
          : 'Цикълът още не е пуснат',
      );
    }
  }

  /** Keeps only answers to questions this side is asked, in a valid form */
  private cleanAnswers(
    review: ReviewRow,
    side: 'SELF' | 'MANAGER',
    answers: Record<string, { text?: string; rating?: number }>,
  ): ReviewAnswers {
    const questions = review.cycle.questions as unknown as ReviewQuestion[];
    const scale = review.cycle.scale as unknown as ScalePoint[];
    const values = new Set(scale.map((s) => s.value));
    const out: ReviewAnswers = {};
    for (const q of questions) {
      if (q.audience !== 'BOTH' && q.audience !== side) continue;
      const a = answers?.[q.id];
      if (!a) continue;
      if (q.type === 'RATING') {
        if (a.rating == null) continue;
        if (!values.has(a.rating)) {
          throw new BadRequestException('Оценка извън скалата');
        }
        out[q.id] = { rating: a.rating };
      } else {
        const text = typeof a.text === 'string' ? a.text.trim() : '';
        if (text.length > 10000) {
          throw new BadRequestException('Отговорът е твърде дълъг');
        }
        if (text) out[q.id] = { text };
      }
    }
    return out;
  }

  private assertComplete(
    review: ReviewRow,
    side: 'SELF' | 'MANAGER',
    answers: ReviewAnswers,
    overall: number | null,
  ) {
    const questions = review.cycle.questions as unknown as ReviewQuestion[];
    const missing = questions.filter(
      (q) =>
        q.required &&
        (q.audience === 'BOTH' || q.audience === side) &&
        !(q.type === 'RATING' ? answers[q.id]?.rating != null : answers[q.id]?.text),
    );
    if (missing.length > 0) {
      throw new BadRequestException(
        `Попълнете задължителните въпроси: ${missing.map((q) => `„${q.title}“`).join(', ')}`,
      );
    }
    if (review.cycle.useRating && overall == null) {
      throw new BadRequestException('Изберете обща оценка');
    }
  }

  private checkOverall(review: ReviewRow, rating: number | null | undefined) {
    if (rating == null) return;
    const scale = review.cycle.scale as unknown as ScalePoint[];
    if (!review.cycle.useRating || !scale.some((s) => s.value === rating)) {
      throw new BadRequestException('Оценка извън скалата');
    }
  }

  async saveSelf(
    companyId: string,
    id: string,
    viewer: ReviewViewer,
    dto: SaveSelfDto,
    submit: boolean,
  ) {
    const review = await this.reviewOf(companyId, id);
    if (this.requireRole(review, viewer) !== 'reviewee') {
      throw new ForbiddenException('Самооценката се попълва от служителя');
    }
    this.assertActive(review);
    if (!review.cycle.includeSelf) {
      throw new BadRequestException('Този цикъл е без самооценка');
    }
    if (review.selfSubmittedAt) {
      throw new BadRequestException('Самооценката вече е изпратена');
    }
    this.checkOverall(review, dto.selfRating);
    const answers = this.cleanAnswers(review, 'SELF', dto.answers);
    const selfRating =
      dto.selfRating !== undefined ? dto.selfRating : review.selfRating;
    if (submit) this.assertComplete(review, 'SELF', answers, selfRating);

    const updated = await this.prisma.performanceReview.update({
      where: { id },
      data: {
        selfAnswers: answers as unknown as Prisma.InputJsonValue,
        selfRating,
        ...(submit && { selfSubmittedAt: new Date() }),
      },
      include: REVIEW_INCLUDE,
    });
    if (submit && review.reviewerId) {
      await this.push.sendToUser(review.reviewerId, {
        title: 'Самооценката е готова',
        body: `${review.user.firstName} ${review.user.lastName} изпрати самооценката си („${review.cycle.name}“).`,
        url: `/dashboard/${companyId}/hr/performance/my`,
        tag: `review-${id}`,
      });
    }
    return this.present(updated, 'reviewee', viewer.hrView);
  }

  async saveManager(
    companyId: string,
    id: string,
    viewer: ReviewViewer,
    dto: SaveManagerDto,
    submit: boolean,
  ) {
    const review = await this.reviewOf(companyId, id);
    if (this.requireRole(review, viewer) !== 'reviewer') {
      throw new ForbiddenException(
        'Оценката се попълва от определения оценяващ',
      );
    }
    this.assertActive(review);
    if (review.managerSubmittedAt) {
      throw new BadRequestException('Оценката вече е изпратена');
    }
    this.checkOverall(review, dto.finalRating);
    const answers = this.cleanAnswers(review, 'MANAGER', dto.answers);
    const finalRating =
      dto.finalRating !== undefined ? dto.finalRating : review.finalRating;
    if (submit) this.assertComplete(review, 'MANAGER', answers, finalRating);

    const updated = await this.prisma.performanceReview.update({
      where: { id },
      data: {
        managerAnswers: answers as unknown as Prisma.InputJsonValue,
        finalRating,
        ...(dto.privateNote !== undefined && {
          privateNote: dto.privateNote?.trim() || null,
        }),
        ...(submit && { managerSubmittedAt: new Date() }),
      },
      include: REVIEW_INCLUDE,
    });
    return this.present(updated, 'reviewer');
  }

  /** The manager's assessment becomes visible to the employee */
  async share(companyId: string, id: string, viewer: ReviewViewer) {
    const review = await this.reviewOf(companyId, id);
    const role = this.requireRole(review, viewer);
    if (role === 'reviewee' || (role === 'hr' && !viewer.hrEdit)) {
      throw new ForbiddenException('Нямате право да споделите оценката');
    }
    this.assertActive(review);
    if (!review.managerSubmittedAt) {
      throw new BadRequestException('Оценката още не е изпратена');
    }
    if (review.sharedAt) {
      throw new BadRequestException('Оценката вече е споделена');
    }
    const updated = await this.prisma.performanceReview.update({
      where: { id },
      data: { sharedAt: new Date() },
      include: REVIEW_INCLUDE,
    });
    await this.push.sendToUser(review.userId, {
      title: 'Оценката ви е готова',
      body: `„${review.cycle.name}“: оценката ви е споделена.`,
      url: `/dashboard/${companyId}/hr/performance/my`,
      tag: `review-${id}`,
    });
    return this.present(updated, role, viewer.hrView);
  }

  async acknowledge(
    companyId: string,
    id: string,
    viewer: ReviewViewer,
    dto: AcknowledgeDto,
  ) {
    const review = await this.reviewOf(companyId, id);
    if (this.requireRole(review, viewer) !== 'reviewee') {
      throw new ForbiddenException('Оценката се потвърждава от служителя');
    }
    this.assertActive(review);
    if (!review.sharedAt) {
      throw new BadRequestException('Оценката още не е споделена');
    }
    if (review.acknowledgedAt) {
      throw new BadRequestException('Оценката вече е потвърдена');
    }
    const updated = await this.prisma.performanceReview.update({
      where: { id },
      data: {
        acknowledgedAt: new Date(),
        employeeComment: dto.comment?.trim() || null,
      },
      include: REVIEW_INCLUDE,
    });
    if (review.reviewerId) {
      await this.push.sendToUser(review.reviewerId, {
        title: 'Оценката е потвърдена',
        body: `${review.user.firstName} ${review.user.lastName} потвърди оценката си („${review.cycle.name}“).`,
        url: `/dashboard/${companyId}/hr/performance/my`,
        tag: `review-${id}`,
      });
    }
    return this.present(updated, 'reviewee', viewer.hrView);
  }

  // ---------- HR actions on a single review ----------

  private async hrReview(companyId: string, id: string, scope: HrScope) {
    const review = await this.reviewOf(companyId, id);
    if (!inScope(scope, review.userId)) {
      throw new NotFoundException('Оценката не е намерена');
    }
    return review;
  }

  /**
   * Another reviewer takes over. Whatever the previous one wrote stays in
   * place as a draft for the new one — nothing is lost on a manager change.
   */
  async setReviewer(
    companyId: string,
    id: string,
    reviewerId: string,
    scope: HrScope,
  ) {
    const review = await this.hrReview(companyId, id, scope);
    if (review.cycle.status === 'CLOSED') {
      throw new BadRequestException('Цикълът е приключен');
    }
    if (reviewerId === review.userId) {
      throw new BadRequestException('Служителят не може да оценява себе си');
    }
    await this.assertMembers(companyId, [reviewerId]);
    await this.prisma.performanceReview.update({
      where: { id },
      data: { reviewerId },
    });
    return { success: true };
  }

  /** Hands a submitted part back for correction */
  async reopen(
    companyId: string,
    id: string,
    part: 'self' | 'manager',
    scope: HrScope,
  ) {
    const review = await this.hrReview(companyId, id, scope);
    this.assertActive(review);
    await this.prisma.performanceReview.update({
      where: { id },
      data:
        part === 'self'
          ? { selfSubmittedAt: null }
          : { managerSubmittedAt: null, sharedAt: null, acknowledgedAt: null },
    });
    return { success: true };
  }

  async removeReview(companyId: string, id: string, scope: HrScope) {
    const review = await this.hrReview(companyId, id, scope);
    if (review.cycle.status === 'CLOSED') {
      throw new BadRequestException('Цикълът е приключен');
    }
    await this.prisma.performanceReview.delete({ where: { id } });
    return { success: true };
  }

  /**
   * Nudges everyone in the cycle (or one review) who still owes something.
   * Returns how many people were reminded.
   */
  async remind(
    companyId: string,
    cycleId: string,
    scope: HrScope,
    reviewId?: string,
  ) {
    const cycle = await this.cycleOf(companyId, cycleId);
    if (cycle.status !== 'ACTIVE') {
      throw new BadRequestException('Цикълът не е пуснат');
    }
    const reviews = await this.prisma.performanceReview.findMany({
      where: {
        cycleId,
        ...scopeWhere(scope),
        ...(reviewId ? { id: reviewId } : {}),
      },
      select: {
        userId: true,
        reviewerId: true,
        selfSubmittedAt: true,
        managerSubmittedAt: true,
        sharedAt: true,
        acknowledgedAt: true,
      },
    });
    return this.sendReminders(companyId, cycle, reviews);
  }

  /** Who owes what → one notification per person. Shared with the daily job. */
  async sendReminders(
    companyId: string,
    cycle: { id: string; name: string; includeSelf: boolean; requireAck: boolean },
    reviews: {
      userId: string;
      reviewerId: string | null;
      selfSubmittedAt: Date | null;
      managerSubmittedAt: Date | null;
      sharedAt: Date | null;
      acknowledgedAt: Date | null;
    }[],
  ) {
    const self = new Set<string>();
    const manager = new Set<string>();
    const ack = new Set<string>();
    for (const r of reviews) {
      const stage = stageOf({ ...r, cycle });
      if (stage === 'SELF') self.add(r.userId);
      // The manager can already write while the self-assessment is awaited
      if ((stage === 'SELF' || stage === 'MANAGER' || stage === 'TO_SHARE') && r.reviewerId) {
        manager.add(r.reviewerId);
      }
      if (stage === 'SHARED') ack.add(r.userId);
    }
    const url = `/dashboard/${companyId}/hr/performance/my`;
    const tag = `review-reminder-${cycle.id}`;
    if (self.size) {
      await this.push.sendToUsers([...self], {
        title: 'Напомняне: самооценка',
        body: `„${cycle.name}“: самооценката ви още не е изпратена.`,
        url,
        tag,
      });
    }
    if (manager.size) {
      await this.push.sendToUsers([...manager], {
        title: 'Напомняне: оценки на екипа',
        body: `„${cycle.name}“: имате недовършени оценки.`,
        url,
        tag,
      });
    }
    if (ack.size) {
      await this.push.sendToUsers([...ack], {
        title: 'Напомняне: потвърдете оценката',
        body: `„${cycle.name}“: оценката ви е споделена и чака потвърждение.`,
        url,
        tag,
      });
    }
    return { reminded: new Set([...self, ...manager, ...ack]).size };
  }
}
