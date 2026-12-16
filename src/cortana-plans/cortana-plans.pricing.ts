// Pure price arithmetic of a Cortana plan: no database, no dates "now".

export interface PricingValues {
  basePrice: number;
  includedUsers: number;
  extraUserPrice: number;
  modulePrice: number;
  aiPrice: number;
  yearlyDiscountPercent: number;
}

export interface AddonValues {
  key: string;
  name: string;
  monthlyPrice: number;
}

export interface PlanChoice {
  users: number;
  aiEnabled: boolean;
  /** Keys of the chosen extras (integrations) */
  addonKeys: string[];
  /** Modules switched on outside the package the company started with */
  extraModuleKeys: string[];
}

export interface PlanLineDraft {
  kind: 'BASE' | 'USER' | 'MODULE' | 'AI' | 'ADDON' | 'CUSTOM';
  key: string | null;
  name: string;
  quantity: number;
  unitPrice: number;
  sortOrder: number;
}

export const MAX_PLAN_USERS = 200;

/** Module names as they are written on the plan and on the sale. */
export const MODULE_NAMES: Record<string, string> = {
  crm: 'CRM',
  erp: 'ERP',
  warehouse: 'Склад',
  sites: 'Обекти',
  production: 'Производство',
  service: 'Сервиз',
  warranties: 'Гаранции',
  hr: 'Човешки ресурси',
  employeeRecords: 'Трудови досиета',
  tickets: 'Задачи',
  cases: 'Казуси',
  pos: 'Каса',
  bi: 'Отчети',
  accountant: 'Счетоводител',
  communication: 'Комуникация',
};

export function moduleName(key: string): string {
  return MODULE_NAMES[key] ?? key;
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** The lines of a plan priced from the price list. */
export function buildPlanLines(
  pricing: PricingValues,
  choice: PlanChoice,
  addons: AddonValues[],
): PlanLineDraft[] {
  const lines: Omit<PlanLineDraft, 'sortOrder'>[] = [
    {
      kind: 'BASE',
      key: null,
      name: `CortanaSoft, основен план (до ${pricing.includedUsers} потребители)`,
      quantity: 1,
      unitPrice: pricing.basePrice,
    },
  ];

  const extraUsers = Math.max(0, choice.users - pricing.includedUsers);
  if (extraUsers > 0) {
    lines.push({
      kind: 'USER',
      key: null,
      name: 'Допълнителен потребител',
      quantity: extraUsers,
      unitPrice: pricing.extraUserPrice,
    });
  }

  for (const key of choice.extraModuleKeys) {
    lines.push({
      kind: 'MODULE',
      key,
      name: `Модул „${moduleName(key)}“`,
      quantity: 1,
      unitPrice: pricing.modulePrice,
    });
  }

  if (choice.aiEnabled) {
    lines.push({
      kind: 'AI',
      key: null,
      name: 'Кортана AI',
      quantity: 1,
      unitPrice: pricing.aiPrice,
    });
  }

  for (const addon of addons) {
    if (!choice.addonKeys.includes(addon.key)) continue;
    lines.push({
      kind: 'ADDON',
      key: addon.key,
      name: addon.name,
      quantity: 1,
      unitPrice: addon.monthlyPrice,
    });
  }

  return lines.map((line, index) => ({ ...line, sortOrder: index }));
}

export function monthlyTotalOf(
  lines: { quantity: number; unitPrice: number }[],
): number {
  return round2(
    lines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0),
  );
}

/**
 * What one payment covers: a month, or twelve months less the yearly
 * discount. Amounts are without VAT.
 */
export function periodAmounts(
  monthlyTotal: number,
  billing: 'MONTHLY' | 'YEARLY',
  yearlyDiscountPercent: number,
) {
  const months = billing === 'YEARLY' ? 12 : 1;
  const gross = round2(monthlyTotal * months);
  const discountPercent = billing === 'YEARLY' ? yearlyDiscountPercent : 0;
  const discount = round2((gross * discountPercent) / 100);
  return {
    months,
    gross,
    discountPercent,
    discount,
    net: round2(gross - discount),
  };
}

/** The same day N months later; the 31st falls back to the month's last day. */
export function addMonths(date: Date, months: number): Date {
  const result = new Date(date);
  const day = result.getDate();
  result.setDate(1);
  result.setMonth(result.getMonth() + months);
  const lastDay = new Date(
    result.getFullYear(),
    result.getMonth() + 1,
    0,
  ).getDate();
  result.setDate(Math.min(day, lastDay));
  return result;
}
