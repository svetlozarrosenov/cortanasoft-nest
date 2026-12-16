import {
  PERMISSIONS_CONFIG,
  RolePermissions,
  createEmptyPermissions,
  createFullPermissions,
} from '../common/config/permissions.config';

/** Version of the terms a registration accepts; bump when the texts change. */
export const TERMS_VERSION = '2026-12-14';
export const TERMS_DOCUMENTS = ['terms', 'privacy', 'gdpr'];

export const TRIAL_DAYS = 14;

/** Name of the role the person who registers the company gets. */
export const OWNER_ROLE_NAME = 'Администратор';

/** Modules every registered company starts with, whatever the industry. */
const BASE_MODULES = [
  'dashboard',
  'crm',
  'erp',
  'warehouse',
  'bi',
  'communication',
  'settings',
  'support',
  'accountant',
];

/** Never given by registration: the platform's own administration. */
const FORBIDDEN_MODULES = ['admin'];

export interface SignupIndustry {
  key: string;
  label: string;
  /** Modules switched on in addition to BASE_MODULES */
  modules: string[];
}

/**
 * The industries offered at registration: the same list as the public site's
 * menu, plus "other". Each one only decides which modules start switched on;
 * the owner can switch the rest on later.
 */
export const SIGNUP_INDUSTRIES: SignupIndustry[] = [
  {
    key: 'installation-service',
    label: 'Монтаж и сервиз',
    modules: ['service', 'warranties', 'sites', 'hr', 'tickets'],
  },
  {
    key: 'construction-sites',
    label: 'Строителство и екипи по обекти',
    modules: ['sites', 'hr', 'tickets'],
  },
  {
    key: 'hvac',
    label: 'Климатици и термопомпи',
    modules: ['service', 'warranties', 'sites', 'hr'],
  },
  {
    key: 'ovk-electrical',
    label: 'ОВК, ВиК и ел. инсталации',
    modules: ['sites', 'hr', 'tickets'],
  },
  {
    key: 'machines-equipment',
    label: 'Машини и оборудване',
    modules: ['service', 'warranties'],
  },
  {
    key: 'office-equipment',
    label: 'Офис и касова техника',
    modules: ['service', 'warranties'],
  },
  {
    key: 'joinery-furniture',
    label: 'Дограма, перголи и мебели',
    modules: ['production', 'sites', 'hr'],
  },
  {
    key: 'shops-restaurants',
    label: 'Магазини и ресторанти',
    modules: ['pos', 'hr'],
  },
  { key: 'other', label: 'Друго', modules: [] },
];

export function findSignupIndustry(key: string): SignupIndustry | undefined {
  return SIGNUP_INDUSTRIES.find((industry) => industry.key === key);
}

/** Module keys an industry starts with, limited to modules that exist. */
export function modulesForIndustry(industry: SignupIndustry): string[] {
  const known = new Set(PERMISSIONS_CONFIG.map((module) => module.key));
  return [...new Set([...BASE_MODULES, ...industry.modules])].filter(
    (key) => known.has(key) && !FORBIDDEN_MODULES.includes(key),
  );
}

/**
 * Permissions of the owner role: the given modules with every page, action
 * and column, everything else switched off.
 */
export function buildOwnerPermissions(moduleKeys: string[]): RolePermissions {
  const permissions = createEmptyPermissions();
  const full = createFullPermissions();
  for (const key of moduleKeys) {
    if (FORBIDDEN_MODULES.includes(key) || !full.modules[key]) continue;
    permissions.modules[key] = full.modules[key];
  }
  for (const key of FORBIDDEN_MODULES) delete permissions.modules[key];
  return permissions;
}

/**
 * Modules the owner of a self-registered company can switch on and off, in
 * the order the screen shows them. Not here: the platform administration and
 * the AI module (it needs the company's own API key first).
 */
export const SELF_SERVICE_MODULES = [
  'crm',
  'erp',
  'warehouse',
  'sites',
  'production',
  'service',
  'warranties',
  'hr',
  'employeeRecords',
  'tickets',
  'cases',
  'pos',
  'bi',
  'accountant',
  'communication',
];

/** Modules that always stay on: without them the owner cannot work at all. */
export const ALWAYS_ON_MODULES = ['dashboard', 'settings', 'support'];

/** The self-service modules that exist in the permissions config. */
export function selfServiceModuleKeys(): string[] {
  const known = new Set(PERMISSIONS_CONFIG.map((module) => module.key));
  return SELF_SERVICE_MODULES.filter((key) => known.has(key));
}
