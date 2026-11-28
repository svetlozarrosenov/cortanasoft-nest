import { NotFoundException } from '@nestjs/common';
import {
  HrScopeService,
  assertInScope,
  inScope,
  scopeWhere,
} from './hr-scope.service';

// boss ─┬─ lead ─┬─ dev1
//       │        └─ dev2
//       └─ office
// hr (nobody below, sees everyone)
const rows = [
  { id: 'uc-boss', userId: 'boss', managerId: null, hrScope: 'TEAM' },
  { id: 'uc-lead', userId: 'lead', managerId: 'uc-boss', hrScope: 'TEAM' },
  { id: 'uc-dev1', userId: 'dev1', managerId: 'uc-lead', hrScope: 'SELF' },
  { id: 'uc-dev2', userId: 'dev2', managerId: 'uc-lead', hrScope: 'SELF' },
  { id: 'uc-office', userId: 'office', managerId: 'uc-boss', hrScope: 'DIRECT' },
  { id: 'uc-hr', userId: 'hr', managerId: null, hrScope: 'ALL' },
].map((r) => ({ ...r, user: { isActive: true } }));

function build(data = rows) {
  const prisma = {
    userCompany: {
      findMany: jest.fn().mockResolvedValue(data),
      findFirst: jest.fn(({ where }: { where: { userId: string } }) =>
        Promise.resolve(data.find((r) => r.userId === where.userId) ?? null),
      ),
    },
  };
  return { service: new HrScopeService(prisma as never), prisma };
}
const ids = (s: { all: boolean; userIds?: string[] }) => [...(s.userIds ?? [])].sort();

describe('HrScopeService', () => {
  it('ALL = no restriction, and costs no tree load', async () => {
    const { service, prisma } = build();
    const scope = await service.resolve('c1', 'hr');
    expect(scope).toEqual({ all: true });
    expect(prisma.userCompany.findMany).not.toHaveBeenCalled();
    expect(scopeWhere(scope)).toEqual({});
  });

  it('TEAM = the person and everyone below, at any depth', async () => {
    const { service } = build();
    expect(ids(await service.resolve('c1', 'boss') as never)).toEqual(['boss', 'dev1', 'dev2', 'lead', 'office']);
    expect(ids(await service.resolve('c1', 'lead') as never)).toEqual(['dev1', 'dev2', 'lead']);
  });

  it('DIRECT = the person and the direct reports only', async () => {
    const { service } = build(
      rows.map((r) => (r.userId === 'boss' ? { ...r, hrScope: 'DIRECT' } : r)),
    );
    expect(ids(await service.resolve('c1', 'boss') as never)).toEqual(['boss', 'lead', 'office']);
  });

  it('SELF = only the person; a team lead never sees sideways or up', async () => {
    const { service } = build();
    const dev = await service.resolve('c1', 'dev1');
    expect(ids(dev as never)).toEqual(['dev1']);
    const lead = await service.resolve('c1', 'lead');
    expect(inScope(lead, 'office')).toBe(false);
    expect(inScope(lead, 'boss')).toBe(false);
    expect(inScope(lead, 'hr')).toBe(false);
  });

  it('someone who is not in the company sees nobody else', async () => {
    const { service } = build();
    expect(ids(await service.resolve('c1', 'stranger') as never)).toEqual(['stranger']);
  });

  it('survives a loop left in old data', async () => {
    const loop = rows.map((r) =>
      r.userId === 'boss' ? { ...r, managerId: 'uc-dev1' } : r,
    );
    const { service } = build(loop);
    expect(ids(await service.resolve('c1', 'lead') as never)).toEqual(['boss', 'dev1', 'dev2', 'lead', 'office']);
  });

  it('lists the managers above a person, nearest first', async () => {
    const { service } = build();
    const tree = await service.loadTree('c1');
    expect(service.managersAbove(tree, 'dev1')).toEqual(['lead', 'boss']);
    expect(service.managersAbove(tree, 'hr')).toEqual([]);
  });

  it('a record outside the scope is "not found", never "forbidden"', async () => {
    const { service } = build();
    const lead = await service.resolve('c1', 'lead');
    expect(() => assertInScope(lead, 'dev1')).not.toThrow();
    expect(() => assertInScope(lead, 'office')).toThrow(NotFoundException);
    expect(scopeWhere(lead)).toEqual({ userId: { in: expect.arrayContaining(['lead', 'dev1', 'dev2']) } });
  });
});
