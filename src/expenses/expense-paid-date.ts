// Payment date chosen when an expense is marked as paid.
//
// A forgotten payment can be recorded with its real date, but only within the
// current or the previous month (Sofia time); anything older is closed and a
// future date is refused. Without a chosen date the payment is "now".

const TIME_ZONE = 'Europe/Sofia';

const monthFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: 'numeric',
});

/** Year * 12 + month of `date` in Sofia time, for comparing months. */
function localMonthIndex(date: Date): number {
  const parts: Record<string, number> = {};
  for (const p of monthFormat.formatToParts(date)) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  return parts.year * 12 + parts.month;
}

export class ExpensePaidDateError extends Error {}

/**
 * Resolves the payment timestamp to store.
 * @param chosen date picked by the user (YYYY-MM-DD), if any
 * @throws ExpensePaidDateError with a message for the user
 */
export function resolveExpensePaidAt(
  chosen: string | undefined | null,
  now: Date = new Date(),
): Date {
  if (!chosen) return now;

  const paidAt = new Date(chosen);
  if (Number.isNaN(paidAt.getTime())) {
    throw new ExpensePaidDateError('Невалидна дата на плащане');
  }
  // A date-only value is UTC midnight, which is still ahead of "now" during
  // the first hours of the local day: today counts as now, later is refused
  if (paidAt.getTime() > now.getTime() + 3 * 3600_000) {
    throw new ExpensePaidDateError('Датата на плащане не може да е в бъдещето');
  }

  const [year, month] = chosen.split('-').map(Number);
  if (year * 12 + month < localMonthIndex(now) - 1) {
    throw new ExpensePaidDateError(
      'Датата на плащане може да е само в текущия или в предишния месец.',
    );
  }

  return paidAt > now ? now : paidAt;
}
