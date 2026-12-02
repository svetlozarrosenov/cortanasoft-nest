import {
  ExpensePaidDateError,
  resolveExpensePaidAt,
} from './expense-paid-date';

const d = (iso: string) => new Date(iso);
// 2 December 2026, 14:00 in Sofia
const now = d('2026-12-02T12:00:00Z');

describe('expense payment date', () => {
  it('no chosen date: the payment is now', () => {
    expect(resolveExpensePaidAt(undefined, now)).toBe(now);
    expect(resolveExpensePaidAt(null, now)).toBe(now);
    expect(resolveExpensePaidAt('', now)).toBe(now);
  });

  it('a day earlier this month is kept as chosen', () => {
    expect(resolveExpensePaidAt('2026-12-01', now).toISOString()).toBe(
      '2026-12-01T00:00:00.000Z',
    );
  });

  it('today is accepted', () => {
    expect(resolveExpensePaidAt('2026-12-02', now).toISOString()).toBe(
      '2026-12-02T00:00:00.000Z',
    );
  });

  it('today just after local midnight is accepted and never stored ahead of now', () => {
    // 00:30 on 2 December in Sofia is still 1 December in UTC
    const early = d('2026-12-01T22:30:00Z');
    expect(resolveExpensePaidAt('2026-12-02', early)).toBe(early);
  });

  it('a future date is refused', () => {
    expect(() => resolveExpensePaidAt('2026-12-03', now)).toThrow(
      ExpensePaidDateError,
    );
    expect(() => resolveExpensePaidAt('2027-01-15', now)).toThrow(
      'не може да е в бъдещето',
    );
  });

  it('the previous month is accepted, first and last day', () => {
    expect(resolveExpensePaidAt('2026-11-01', now).toISOString()).toBe(
      '2026-11-01T00:00:00.000Z',
    );
    expect(resolveExpensePaidAt('2026-11-30', now).toISOString()).toBe(
      '2026-11-30T00:00:00.000Z',
    );
  });

  it('two months back and older is refused', () => {
    expect(() => resolveExpensePaidAt('2026-10-31', now)).toThrow(
      'само в текущия или в предишния месец',
    );
    expect(() => resolveExpensePaidAt('2026-09-15', now)).toThrow(
      ExpensePaidDateError,
    );
    expect(() => resolveExpensePaidAt('2025-12-02', now)).toThrow(
      ExpensePaidDateError,
    );
  });

  it('in January the previous month is December of the year before', () => {
    const january = d('2027-01-10T10:00:00Z');
    expect(resolveExpensePaidAt('2026-12-20', january).toISOString()).toBe(
      '2026-12-20T00:00:00.000Z',
    );
    expect(() => resolveExpensePaidAt('2026-11-30', january)).toThrow(
      ExpensePaidDateError,
    );
  });

  it('the month is taken in Sofia time, not UTC', () => {
    // 1 January 00:30 in Sofia is still 31 December in UTC:
    // the current month is January, so November is already closed
    const newYear = d('2026-12-31T22:30:00Z');
    expect(() => resolveExpensePaidAt('2026-11-30', newYear)).toThrow(
      ExpensePaidDateError,
    );
    expect(resolveExpensePaidAt('2026-12-31', newYear).toISOString()).toBe(
      '2026-12-31T00:00:00.000Z',
    );
  });

  it('garbage is refused', () => {
    expect(() => resolveExpensePaidAt('not-a-date', now)).toThrow(
      ExpensePaidDateError,
    );
  });
});
