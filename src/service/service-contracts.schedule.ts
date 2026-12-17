import { ServiceContractBilling, ServiceVisitStatus } from '@prisma/client';

// Dates here are calendar days kept as UTC midnight, the way Prisma reads
// @db.Date columns.

/** A contract that ends within this many days is "expiring". */
export const EXPIRING_DAYS = 30;
const MAX_VISITS = 240;

export type ContractState =
  'DRAFT' | 'ACTIVE' | 'EXPIRING' | 'EXPIRED' | 'TERMINATED';
export type VisitState = 'PLANNED' | 'OPENED' | 'DONE' | 'SKIPPED';

export const dayKey = (date: Date) => date.toISOString().slice(0, 10);
export const fromDayKey = (key: string) => new Date(`${key}T00:00:00.000Z`);

/** Today in Bulgaria, whatever the server's own time zone is. */
export function today(now = new Date()): Date {
  return fromDayKey(
    now.toLocaleDateString('en-CA', { timeZone: 'Europe/Sofia' }),
  );
}

export function monthStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

/** Adds months; 31 January + 1 month is the last day of February. */
export function addMonths(date: Date, months: number): Date {
  const first = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1),
  );
  const lastDay = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
  ).getUTCDate();
  first.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return first;
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

/**
 * Every month a visit is due in, from the first one to the end of the term.
 * A year from 16 December ends on 15 December: that last December already
 * belongs to the next term, so the month counts only from the day of the
 * start on.
 */
export function visitMonths(
  startDate: Date,
  firstVisitMonth: Date,
  endDate: Date,
  everyMonths: number,
): Date[] {
  const months: Date[] = [];
  if (everyMonths < 1) return months;
  const first = monthStart(firstVisitMonth);
  for (let i = 0; i < MAX_VISITS; i++) {
    const month = addMonths(first, i * everyMonths);
    const lastDay = addDays(addMonths(month, 1), -1).getUTCDate();
    const day = addDays(month, Math.min(startDate.getUTCDate(), lastDay) - 1);
    if (day > endDate) break;
    months.push(month);
  }
  return months;
}

/** What the visit looks like to people: its own status plus its request. */
export function visitState(visit: {
  status: ServiceVisitStatus;
  serviceOrder?: { status: string } | null;
}): VisitState {
  if (visit.status === 'SKIPPED') return 'SKIPPED';
  if (visit.status === 'DONE') return 'DONE';
  const request = visit.serviceOrder?.status;
  if (request === 'READY' || request === 'DELIVERED') return 'DONE';
  // A refused request leaves the visit to be opened again
  return request && request !== 'CANCELED' ? 'OPENED' : 'PLANNED';
}

export function contractState(
  contract: {
    status: string;
    endDate: Date;
    renewal?: { status: string } | null;
  },
  on: Date,
): ContractState {
  if (contract.status === 'DRAFT') return 'DRAFT';
  if (contract.status === 'TERMINATED') return 'TERMINATED';
  if (contract.endDate < on) return 'EXPIRED';
  const renewed = contract.renewal && contract.renewal.status !== 'DRAFT';
  return !renewed && contract.endDate <= addDays(on, EXPIRING_DAYS)
    ? 'EXPIRING'
    : 'ACTIVE';
}

export interface ContractCharge {
  key: string;
  /** From this day on the charge should be invoiced. */
  dueDate: Date;
  periodStart: Date | null;
  periodEnd: Date | null;
  visitId: string | null;
  amount: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Everything the customer pays under the contract, worked out from the terms.
 * A last contract year shorter than 12 months costs its share of the price.
 * After a termination only what was already due stays.
 */
export function contractCharges(contract: {
  billing: ServiceContractBilling;
  price: number;
  startDate: Date;
  endDate: Date;
  terminatedAt?: Date | null;
  visits: { id: string; state: VisitState; doneOn: Date | null }[];
}): ContractCharge[] {
  const { billing, price, startDate, endDate } = contract;
  if (price <= 0) return [];

  if (billing === 'PER_VISIT') {
    return contract.visits
      .filter((visit) => visit.state === 'DONE')
      .map((visit) => ({
        key: `V:${visit.id}`,
        dueDate: visit.doneOn ?? startDate,
        periodStart: null,
        periodEnd: null,
        visitId: visit.id,
        amount: round2(price),
      }));
  }

  const charges: ContractCharge[] = [];
  if (billing === 'UPFRONT') {
    charges.push({
      key: 'ALL',
      dueDate: startDate,
      periodStart: startDate,
      periodEnd: endDate,
      visitId: null,
      amount: round2(price),
    });
  } else {
    for (let year = 0; ; year++) {
      const from = addMonths(startDate, year * 12);
      if (from > endDate) break;
      const fullYearEnd = addDays(addMonths(startDate, (year + 1) * 12), -1);
      const to = fullYearEnd < endDate ? fullYearEnd : endDate;
      const days = (to.getTime() - from.getTime()) / 86_400_000 + 1;
      const fullDays =
        (fullYearEnd.getTime() - from.getTime()) / 86_400_000 + 1;
      charges.push({
        key: `Y${year + 1}`,
        dueDate: from,
        periodStart: from,
        periodEnd: to,
        visitId: null,
        amount: round2(price * (days / fullDays)),
      });
    }
  }
  const { terminatedAt } = contract;
  return terminatedAt
    ? charges.filter((charge) => charge.dueDate < terminatedAt)
    : charges;
}
