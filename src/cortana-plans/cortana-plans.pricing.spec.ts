import {
  addMonths,
  buildPlanLines,
  monthlyTotalOf,
  periodAmounts,
} from './cortana-plans.pricing';

const pricing = {
  basePrice: 100,
  includedUsers: 4,
  extraUserPrice: 30,
  modulePrice: 10,
  aiPrice: 30,
  yearlyDiscountPercent: 10,
};
const addons = [{ key: 'econt', name: 'Еконт', monthlyPrice: 20 }];

describe('cortana plan pricing', () => {
  it('prices the base plan alone at the base price', () => {
    const lines = buildPlanLines(
      pricing,
      { users: 4, aiEnabled: false, addonKeys: [], extraModuleKeys: [] },
      addons,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0].kind).toBe('BASE');
    expect(monthlyTotalOf(lines)).toBe(100);
  });

  it('adds users above the included ones, modules, AI and chosen extras', () => {
    const lines = buildPlanLines(
      pricing,
      {
        users: 7,
        aiEnabled: true,
        addonKeys: ['econt', 'unknown'],
        extraModuleKeys: ['hr', 'pos'],
      },
      addons,
    );
    expect(lines.map((line) => line.kind)).toEqual([
      'BASE',
      'USER',
      'MODULE',
      'MODULE',
      'AI',
      'ADDON',
    ]);
    expect(lines[1].quantity).toBe(3);
    // 100 + 3×30 + 2×10 + 30 + 20
    expect(monthlyTotalOf(lines)).toBe(260);
    expect(lines.map((line) => line.sortOrder)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('never charges for fewer users than the plan includes', () => {
    const lines = buildPlanLines(
      pricing,
      { users: 2, aiEnabled: false, addonKeys: [], extraModuleKeys: [] },
      addons,
    );
    expect(monthlyTotalOf(lines)).toBe(100);
  });

  it('charges a month as it is and a year with the discount', () => {
    expect(periodAmounts(130, 'MONTHLY', 10)).toEqual({
      months: 1,
      gross: 130,
      discountPercent: 0,
      discount: 0,
      net: 130,
    });
    expect(periodAmounts(130, 'YEARLY', 10)).toEqual({
      months: 12,
      gross: 1560,
      discountPercent: 10,
      discount: 156,
      net: 1404,
    });
  });

  it('moves a date by whole months and clamps the end of the month', () => {
    expect(addMonths(new Date(2026, 11, 15), 1)).toEqual(new Date(2027, 0, 15));
    expect(addMonths(new Date(2027, 0, 31), 1)).toEqual(new Date(2027, 1, 28));
    expect(addMonths(new Date(2028, 1, 29), 12)).toEqual(new Date(2029, 1, 28));
  });
});
