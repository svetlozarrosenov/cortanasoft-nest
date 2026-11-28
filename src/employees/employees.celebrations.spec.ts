import { BadRequestException } from '@nestjs/common';
import { EmployeesService, nextOccurrence } from './employees.service';

describe('nextOccurrence', () => {
  it('returns this year when the day is still ahead, next year otherwise', () => {
    expect(nextOccurrence(new Date('1990-12-05'), '2026-11-28')).toEqual({ key: '2026-12-05', year: 2026 });
    expect(nextOccurrence(new Date('1990-11-28'), '2026-11-28')).toEqual({ key: '2026-11-28', year: 2026 });
    expect(nextOccurrence(new Date('1990-03-01'), '2026-11-28')).toEqual({ key: '2027-03-01', year: 2027 });
  });

  it('moves 29 February to the 28th in a non-leap year', () => {
    expect(nextOccurrence(new Date('2020-02-29'), '2027-02-01').key).toBe('2027-02-28');
    expect(nextOccurrence(new Date('2020-02-29'), '2028-02-01').key).toBe('2028-02-29');
  });
});

describe('EmployeesService.celebrations', () => {
  const member = (id: string, birthDate: string | null, hireDate: string | null) => ({
    birthDate: birthDate ? new Date(birthDate) : null,
    hireDate: hireDate ? new Date(hireDate) : null,
    position: { name: 'Учител' },
    user: { id, firstName: id, lastName: 'Тест' },
  });

  function build(members: unknown[]) {
    const prisma = { userCompany: { findMany: jest.fn().mockResolvedValue(members) } };
    return { service: new EmployeesService(prisma as never, {} as never), prisma };
  }

  it('lists birthdays and anniversaries of the next 30 days, soonest first', async () => {
    const { service, prisma } = build([
      member('a', '1990-12-10', '2021-12-01'),
      member('b', '1985-06-01', '2023-11-30'),
    ]);

    const r = await service.celebrations('c1', '2026-11-28');

    expect(r.map((x) => [x.userId, x.kind, x.date, x.years])).toEqual([
      ['b', 'ANNIVERSARY', '2026-11-30', 3],
      ['a', 'ANNIVERSARY', '2026-12-01', 5],
      ['a', 'BIRTHDAY', '2026-12-10', null],
    ]);
    // Only active people are asked for
    expect(prisma.userCompany.findMany.mock.calls[0][0].where.user).toEqual({ isActive: true });
  });

  it('never exposes the birth year and skips the hire day itself', async () => {
    const { service } = build([member('a', '1990-11-28', '2026-11-28')]);

    const r = await service.celebrations('c1', '2026-11-28');

    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ kind: 'BIRTHDAY', daysUntil: 0, years: null });
    expect(JSON.stringify(r)).not.toContain('1990');
  });
});

describe('EmployeesService direct manager', () => {
  function build(rows: Record<string, { id: string; managerId: string | null }>) {
    const prisma = {
      userCompany: {
        findFirst: jest.fn(({ where }: { where: { userId?: string; id?: string } }) =>
          Promise.resolve(
            where.userId
              ? (Object.values(rows).find((r) => r.id === `uc-${where.userId}`) ?? null)
              : (rows[where.id!] ?? null),
          ),
        ),
        update: jest.fn(),
      },
      position: { findFirst: jest.fn() },
      user: { findUnique: jest.fn() },
      company: { findUnique: jest.fn().mockResolvedValue({ defaultAnnualLeaveDays: 20 }) },
    };
    return { service: new EmployeesService(prisma as never, {} as never), prisma };
  }

  it('refuses a manager who reports to the employee (loop)', async () => {
    // boss ← mid ← junior; making junior the manager of boss closes a loop
    const { service, prisma } = build({
      'uc-boss': { id: 'uc-boss', managerId: null },
      'uc-mid': { id: 'uc-mid', managerId: 'uc-boss' },
      'uc-junior': { id: 'uc-junior', managerId: 'uc-mid' },
    });

    await expect(
      service.setManager('c1', 'boss', 'junior'),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.userCompany.update).not.toHaveBeenCalled();
  });

  it('refuses the employee as their own manager and a manager from another company', async () => {
    const { service } = build({ 'uc-a': { id: 'uc-a', managerId: null } });

    await expect(service.setManager('c1', 'a', 'a')).rejects.toThrow(BadRequestException);
    await expect(service.setManager('c1', 'a', 'stranger')).rejects.toThrow(BadRequestException);
  });
});
