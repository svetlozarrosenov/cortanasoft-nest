import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { PerformanceService, stageOf } from './performance.service';
import type { ReviewViewer } from './performance.service';
import { DEFAULT_QUESTIONS, DEFAULT_SCALE } from './review-defaults';

const ALL = { all: true as const };

const cycle = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  name: 'Годишна оценка',
  status: 'ACTIVE',
  periodStart: new Date('2026-01-01'),
  periodEnd: new Date('2026-12-31'),
  selfDueAt: null,
  managerDueAt: null,
  includeSelf: true,
  useRating: true,
  requireAck: true,
  questions: DEFAULT_QUESTIONS,
  scale: DEFAULT_SCALE,
  companyId: 'co',
  ...over,
});

const review = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  cycleId: 'c1',
  companyId: 'co',
  userId: 'emp',
  reviewerId: 'boss',
  selfAnswers: { achievements: { text: 'Пуснах проекта' } },
  managerAnswers: { achievements: { text: 'Силна година' } },
  selfRating: 4,
  finalRating: 3,
  privateNote: 'Готов за повишение догодина',
  selfSubmittedAt: null,
  managerSubmittedAt: null,
  sharedAt: null,
  acknowledgedAt: null,
  employeeComment: null,
  user: { id: 'emp', firstName: 'Ема', lastName: 'Иванова' },
  reviewer: { id: 'boss', firstName: 'Борис', lastName: 'Петров' },
  cycle: cycle(),
  ...over,
});

const viewer = (userId: string, over: Partial<ReviewViewer> = {}): ReviewViewer => ({
  userId,
  hrView: false,
  hrEdit: false,
  scope: ALL,
  ...over,
});

function build(row: ReturnType<typeof review> | null = review()) {
  const prisma = {
    performanceReview: {
      findFirst: jest.fn().mockResolvedValue(row),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...row, ...data }),
      ),
      createMany: jest.fn(),
      delete: jest.fn(),
    },
    reviewCycle: {
      findFirst: jest.fn().mockResolvedValue(cycle()),
      update: jest.fn((a: { data: Record<string, unknown> }) => Promise.resolve({ ...cycle(), ...a.data })),
      create: jest.fn((a: { data: unknown }) => Promise.resolve(a.data)),
      delete: jest.fn(),
    },
    reviewTemplate: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue({ id: 't1', questions: DEFAULT_QUESTIONS, scale: DEFAULT_SCALE }),
      create: jest.fn((a: { data: unknown }) => Promise.resolve(a.data)),
    },
    userCompany: { count: jest.fn(({ where }: { where: { userId: { in: string[] } } }) => Promise.resolve(where.userId.in.length)) },
  };
  const push = { sendToUser: jest.fn(), sendToUsers: jest.fn() };
  const hrScope = {
    loadTree: jest.fn().mockResolvedValue({ byUser: new Map([['boss', { active: true }]]), children: new Map() }),
    managersAbove: jest.fn((_t: unknown, id: string) => (id === 'emp' ? ['boss'] : [])),
  };
  const service = new PerformanceService(prisma as never, push as never, hrScope as never);
  return { service, prisma, push };
}

const fullAnswers = {
  achievements: { text: 'a' },
  improve: { text: 'b' },
  goals: { text: 'c' },
};

describe('stageOf', () => {
  const c = { includeSelf: true, requireAck: true };
  const at = new Date();
  it('walks self → manager → to share → shared → done', () => {
    const base = { selfSubmittedAt: null, managerSubmittedAt: null, sharedAt: null, acknowledgedAt: null, cycle: c };
    expect(stageOf(base)).toBe('SELF');
    expect(stageOf({ ...base, selfSubmittedAt: at })).toBe('MANAGER');
    expect(stageOf({ ...base, selfSubmittedAt: at, managerSubmittedAt: at })).toBe('TO_SHARE');
    expect(stageOf({ ...base, managerSubmittedAt: at, sharedAt: at })).toBe('SHARED');
    expect(stageOf({ ...base, managerSubmittedAt: at, sharedAt: at, acknowledgedAt: at })).toBe('DONE');
  });
  it('skips the steps a cycle does not use', () => {
    const base = { selfSubmittedAt: null, managerSubmittedAt: null, sharedAt: null, acknowledgedAt: null };
    expect(stageOf({ ...base, cycle: { includeSelf: false, requireAck: true } })).toBe('MANAGER');
    expect(stageOf({ ...base, managerSubmittedAt: at, sharedAt: at, cycle: { includeSelf: true, requireAck: false } })).toBe('DONE');
  });
});

describe('PerformanceService — who sees what', () => {
  it('the person being reviewed reads the shared assessment but not who wrote it', async () => {
    const { service } = build(review({ managerSubmittedAt: new Date(), sharedAt: new Date() }));
    const r = await service.getReview('co', 'r1', viewer('emp'));
    expect(r.managerAnswers).toEqual({ achievements: { text: 'Силна година' } });
    expect(r.reviewer).toBeNull();
    expect(r.reviewerId).toBeNull();
  });

  it('whoever may assign reviewers knows the reviewer, even of their own review', async () => {
    const { service } = build();
    const r = await service.getReview('co', 'r1', viewer('emp', { hrView: true }));
    expect(r.role).toBe('reviewee');
    expect(r.reviewer).toEqual({ id: 'boss', firstName: 'Борис', lastName: 'Петров' });
  });

  it('the reviewer and HR see who reviews', async () => {
    const { service } = build();
    expect((await service.getReview('co', 'r1', viewer('boss'))).reviewerId).toBe('boss');
    expect((await service.getReview('co', 'r1', viewer('hr', { hrView: true }))).reviewerId).toBe('boss');
  });

  it('the list of my own reviews does not name the reviewer either', async () => {
    const { service, prisma } = build();
    prisma.performanceReview.findMany.mockResolvedValue([review()]);
    (prisma.userCompany as Record<string, unknown>).findFirst = jest.fn().mockResolvedValue({ role: { permissions: {} } });
    const mine = await service.mine('co', 'emp');
    expect(mine.own).toHaveLength(1);
    expect(mine.own[0].reviewer).toBeNull();
  });

  it('the employee never sees the private note, nor the manager\'s part before it is shared', async () => {
    const { service } = build(review({ managerSubmittedAt: new Date() }));
    const r = await service.getReview('co', 'r1', viewer('emp'));
    expect(r.role).toBe('reviewee');
    expect(r.privateNote).toBeNull();
    expect(r.managerAnswers).toEqual({});
    expect(r.finalRating).toBeNull();
    expect(r.selfAnswers).toEqual({ achievements: { text: 'Пуснах проекта' } });
  });

  it('after sharing the employee sees the assessment — still without the private note', async () => {
    const { service } = build(review({ managerSubmittedAt: new Date(), sharedAt: new Date() }));
    const r = await service.getReview('co', 'r1', viewer('emp'));
    expect(r.finalRating).toBe(3);
    expect(r.managerAnswers).toEqual({ achievements: { text: 'Силна година' } });
    expect(r.privateNote).toBeNull();
  });

  it('the manager reads the self-assessment only once it is handed in', async () => {
    const { service } = build(review());
    const before = await service.getReview('co', 'r1', viewer('boss'));
    expect(before.selfAnswers).toEqual({});
    expect(before.selfRating).toBeNull();
    expect(before.privateNote).toBe('Готов за повишение догодина');

    const { service: s2 } = build(review({ selfSubmittedAt: new Date() }));
    const after = await s2.getReview('co', 'r1', viewer('boss'));
    expect(after.selfRating).toBe(4);
  });

  it('a stranger, and HR outside their scope, get "not found"', async () => {
    const { service } = build(review());
    await expect(service.getReview('co', 'r1', viewer('other'))).rejects.toThrow(NotFoundException);
    const scoped = viewer('hr', { hrView: true, scope: { all: false, userIds: ['hr', 'x'], level: 'TEAM' } });
    await expect(service.getReview('co', 'r1', scoped)).rejects.toThrow(NotFoundException);
    const hr = await service.getReview('co', 'r1', viewer('hr', { hrView: true }));
    expect(hr.role).toBe('hr');
    expect(hr.privateNote).toBe('Готов за повишение догодина');
  });

  it('HR looking at their own review sees it as an employee', async () => {
    const { service } = build(review({ managerSubmittedAt: new Date() }));
    const r = await service.getReview('co', 'r1', viewer('emp', { hrView: true, hrEdit: true }));
    expect(r.role).toBe('reviewee');
    expect(r.privateNote).toBeNull();
    expect(r.finalRating).toBeNull();
  });

  it('participants do not see a cycle that is still a draft', async () => {
    const { service } = build(review({ cycle: cycle({ status: 'DRAFT' }) }));
    await expect(service.getReview('co', 'r1', viewer('emp'))).rejects.toThrow(NotFoundException);
    await expect(service.getReview('co', 'r1', viewer('hr', { hrView: true }))).resolves.toBeDefined();
  });
});

describe('PerformanceService — filling in', () => {
  it('only the employee writes the self-assessment, only the reviewer the manager part', async () => {
    const { service } = build(review());
    await expect(service.saveSelf('co', 'r1', viewer('boss'), { answers: {} }, false)).rejects.toThrow(ForbiddenException);
    await expect(service.saveManager('co', 'r1', viewer('emp'), { answers: {} }, false)).rejects.toThrow(ForbiddenException);
    await expect(
      service.saveManager('co', 'r1', viewer('hr', { hrView: true, hrEdit: true }), { answers: {} }, false),
    ).rejects.toThrow(ForbiddenException);
  });

  it('a draft saves anything; submitting needs the required answers and the overall rating', async () => {
    const { service, prisma } = build(review({ selfRating: null }));
    await service.saveSelf('co', 'r1', viewer('emp'), { answers: { achievements: { text: ' начало ' } } }, false);
    expect(prisma.performanceReview.update.mock.calls[0][0].data.selfAnswers).toEqual({ achievements: { text: 'начало' } });

    await expect(
      service.saveSelf('co', 'r1', viewer('emp'), { answers: { achievements: { text: 'a' } }, selfRating: 4 }, true),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.saveSelf('co', 'r1', viewer('emp'), { answers: fullAnswers }, true),
    ).rejects.toThrow(BadRequestException); // no overall rating

    await service.saveSelf('co', 'r1', viewer('emp'), { answers: fullAnswers, selfRating: 4 }, true);
    expect(prisma.performanceReview.update.mock.calls.at(-1)![0].data.selfSubmittedAt).toBeInstanceOf(Date);
  });

  it('ignores answers to unknown questions and refuses a rating off the scale', async () => {
    const { service, prisma } = build(review());
    await service.saveManager('co', 'r1', viewer('boss'), { answers: { hacked: { text: 'x' }, goals: { text: 'g' } } }, false);
    expect(prisma.performanceReview.update.mock.calls[0][0].data.managerAnswers).toEqual({ goals: { text: 'g' } });
    await expect(
      service.saveManager('co', 'r1', viewer('boss'), { answers: {}, finalRating: 9 }, false),
    ).rejects.toThrow(BadRequestException);
  });

  it('nothing is written once submitted, or when the cycle is closed', async () => {
    const { service } = build(review({ selfSubmittedAt: new Date() }));
    await expect(service.saveSelf('co', 'r1', viewer('emp'), { answers: {} }, false)).rejects.toThrow(BadRequestException);
    const { service: closed } = build(review({ cycle: cycle({ status: 'CLOSED' }) }));
    await expect(closed.saveManager('co', 'r1', viewer('boss'), { answers: {} }, false)).rejects.toThrow(BadRequestException);
  });

  it('share → acknowledge, in that order, by the right people', async () => {
    const { service } = build(review());
    await expect(service.share('co', 'r1', viewer('boss'))).rejects.toThrow(BadRequestException); // not submitted
    const { service: s2, push } = build(review({ managerSubmittedAt: new Date() }));
    await expect(s2.share('co', 'r1', viewer('emp'))).rejects.toThrow(ForbiddenException);
    await expect(s2.acknowledge('co', 'r1', viewer('emp'), {})).rejects.toThrow(BadRequestException); // not shared
    await s2.share('co', 'r1', viewer('boss'));
    expect(push.sendToUser).toHaveBeenCalledWith('emp', expect.anything());

    const { service: s3, prisma } = build(review({ managerSubmittedAt: new Date(), sharedAt: new Date() }));
    await expect(s3.acknowledge('co', 'r1', viewer('boss'), {})).rejects.toThrow(ForbiddenException);
    await s3.acknowledge('co', 'r1', viewer('emp'), { comment: ' Съгласна съм ' });
    expect(prisma.performanceReview.update.mock.calls[0][0].data.employeeComment).toBe('Съгласна съм');
  });
});

describe('PerformanceService — cycles', () => {
  it('a new cycle takes the reviewer from the org chart and a snapshot of the template', async () => {
    const { service, prisma } = build();
    await service.createCycle('co', 'hr', {
      name: 'Годишна', periodStart: '2026-01-01', periodEnd: '2026-12-31', templateId: 't1', participantIds: ['emp', 'solo'],
    }, ALL);
    const data = prisma.reviewCycle.create.mock.calls[0][0].data as { reviews: { create: { userId: string; reviewerId: string | null }[] }; questions: unknown };
    expect(data.questions).toEqual(DEFAULT_QUESTIONS);
    expect(data.reviews.create).toEqual([
      { companyId: 'co', userId: 'emp', reviewerId: 'boss' },
      { companyId: 'co', userId: 'solo', reviewerId: null },
    ]);
  });

  it('does not launch while someone has no reviewer', async () => {
    const { service, prisma, push } = build();
    prisma.reviewCycle.findFirst.mockResolvedValue(cycle({ status: 'DRAFT' }));
    prisma.performanceReview.findMany.mockResolvedValue([
      { userId: 'emp', reviewerId: 'boss' },
      { userId: 'solo', reviewerId: null },
    ]);
    await expect(service.launchCycle('co', 'c1')).rejects.toThrow(BadRequestException);
    expect(push.sendToUsers).not.toHaveBeenCalled();

    prisma.performanceReview.findMany.mockResolvedValue([{ userId: 'emp', reviewerId: 'boss' }]);
    await service.launchCycle('co', 'c1');
    expect(prisma.reviewCycle.update.mock.calls[0][0].data.status).toBe('ACTIVE');
    expect(push.sendToUsers).toHaveBeenCalledTimes(2);
  });

  it('a manager change keeps what was written', async () => {
    const { service, prisma } = build(review());
    await service.setReviewer('co', 'r1', 'newboss', ALL);
    expect(prisma.performanceReview.update.mock.calls[0][0].data).toEqual({ reviewerId: 'newboss' });
    await expect(service.setReviewer('co', 'r1', 'emp', ALL)).rejects.toThrow(BadRequestException);
  });

  it('only a draft cycle can be deleted', async () => {
    const { service, prisma } = build();
    await expect(service.removeCycle('co', 'c1')).rejects.toThrow(BadRequestException);
    expect(prisma.reviewCycle.delete).not.toHaveBeenCalled();
  });

  it('reminders go once per person, for what they actually owe', async () => {
    const { service, push } = build();
    const at = new Date();
    const res = await service.sendReminders('co', cycle(), [
      { userId: 'a', reviewerId: 'boss', selfSubmittedAt: null, managerSubmittedAt: null, sharedAt: null, acknowledgedAt: null },
      { userId: 'b', reviewerId: 'boss', selfSubmittedAt: at, managerSubmittedAt: null, sharedAt: null, acknowledgedAt: null },
      { userId: 'c', reviewerId: 'boss', selfSubmittedAt: at, managerSubmittedAt: at, sharedAt: at, acknowledgedAt: null },
      { userId: 'd', reviewerId: 'boss', selfSubmittedAt: at, managerSubmittedAt: at, sharedAt: at, acknowledgedAt: at },
    ]);
    expect(res.reminded).toBe(3); // a (self), boss (team), c (acknowledge)
    expect(push.sendToUsers.mock.calls.map((c) => c[0])).toEqual([['a'], ['boss'], ['c']]);
  });
});
