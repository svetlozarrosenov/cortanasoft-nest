import {
  contractCharges,
  contractState,
  dayKey,
  fromDayKey as d,
  today,
  visitMonths,
  visitState,
} from './service-contracts.schedule';

describe('service contract schedule', () => {
  it('lists the months of the visits up to the end of the term', () => {
    expect(
      visitMonths(d('2027-04-01'), d('2027-04-01'), d('2028-03-31'), 6).map(
        dayKey,
      ),
    ).toEqual(['2027-04-01', '2027-10-01']);
    expect(
      visitMonths(d('2027-04-01'), d('2027-04-15'), d('2028-04-01'), 12).map(
        dayKey,
      ),
    ).toEqual(['2027-04-01', '2028-04-01']);
    const start = d('2027-01-01');
    expect(visitMonths(start, d('2027-04-01'), d('2027-03-01'), 6)).toEqual([]);
    expect(visitMonths(start, d('2027-04-01'), d('2030-01-01'), 0)).toEqual([]);
  });

  it('a year has two half-yearly visits whatever day it starts on', () => {
    const year = (start: string, end: string) =>
      visitMonths(d(start), d(start), d(end), 6).map(dayKey);
    expect(year('2026-12-16', '2027-12-15')).toEqual([
      '2026-12-01',
      '2027-06-01',
    ]);
    expect(year('2027-01-31', '2028-01-30')).toEqual([
      '2027-01-01',
      '2027-07-01',
    ]);
  });

  it('takes the day from Bulgaria, not from the server', () => {
    expect(dayKey(today(new Date('2026-12-16T22:30:00Z')))).toBe('2026-12-17');
  });

  it('reads the state of a visit from its request', () => {
    const visit = (status: 'PLANNED' | 'DONE' | 'SKIPPED', request?: string) =>
      visitState({
        status,
        serviceOrder: request ? { status: request } : null,
      });
    expect(visit('PLANNED')).toBe('PLANNED');
    expect(visit('PLANNED', 'NEW')).toBe('OPENED');
    expect(visit('PLANNED', 'READY')).toBe('DONE');
    expect(visit('PLANNED', 'DELIVERED')).toBe('DONE');
    expect(visit('PLANNED', 'CANCELED')).toBe('PLANNED');
    expect(visit('DONE')).toBe('DONE');
    expect(visit('SKIPPED')).toBe('SKIPPED');
  });

  it('tells expiring, expired and renewed contracts apart', () => {
    const on = d('2026-12-16');
    const state = (
      endDate: string,
      status = 'ACTIVE',
      renewal: { status: string } | null = null,
    ) => contractState({ status, endDate: d(endDate), renewal }, on);
    expect(state('2027-06-01')).toBe('ACTIVE');
    expect(state('2027-01-15')).toBe('EXPIRING');
    expect(state('2027-01-16')).toBe('ACTIVE');
    expect(state('2026-12-16')).toBe('EXPIRING');
    expect(state('2026-12-15')).toBe('EXPIRED');
    expect(state('2027-01-01', 'ACTIVE', { status: 'DRAFT' })).toBe('EXPIRING');
    expect(state('2027-01-01', 'ACTIVE', { status: 'ACTIVE' })).toBe('ACTIVE');
    expect(state('2020-01-01', 'DRAFT')).toBe('DRAFT');
    expect(state('2030-01-01', 'TERMINATED')).toBe('TERMINATED');
  });

  describe('charges', () => {
    const base = {
      price: 300,
      startDate: d('2027-01-15'),
      endDate: d('2029-01-14'),
      visits: [],
    };

    it('whole term at once', () => {
      const charges = contractCharges({ ...base, billing: 'UPFRONT' });
      expect(charges).toHaveLength(1);
      expect(charges[0]).toMatchObject({ key: 'ALL', amount: 300 });
      expect(dayKey(charges[0].dueDate)).toBe('2027-01-15');
    });

    it('every contract year, the short last one by its share', () => {
      const years = contractCharges({ ...base, billing: 'YEARLY' });
      expect(years.map((c) => [c.key, dayKey(c.dueDate), c.amount])).toEqual([
        ['Y1', '2027-01-15', 300],
        ['Y2', '2028-01-15', 300],
      ]);
      const short = contractCharges({
        ...base,
        billing: 'YEARLY',
        endDate: d('2028-07-14'),
      });
      expect(short).toHaveLength(2);
      expect(short[1].amount).toBeGreaterThan(145);
      expect(short[1].amount).toBeLessThan(155);
    });

    it('only finished visits when paid per visit', () => {
      const charges = contractCharges({
        ...base,
        billing: 'PER_VISIT',
        visits: [
          { id: 'a', state: 'DONE', doneOn: d('2027-04-10') },
          { id: 'b', state: 'OPENED', doneOn: null },
          { id: 'c', state: 'SKIPPED', doneOn: null },
        ],
      });
      expect(charges.map((c) => [c.key, dayKey(c.dueDate)])).toEqual([
        ['V:a', '2027-04-10'],
      ]);
    });

    it('stops at the termination and is empty without a price', () => {
      expect(
        contractCharges({
          ...base,
          billing: 'YEARLY',
          terminatedAt: d('2027-12-01'),
        }).map((c) => c.key),
      ).toEqual(['Y1']);
      expect(
        contractCharges({ ...base, price: 0, billing: 'UPFRONT' }),
      ).toEqual([]);
    });
  });
});
