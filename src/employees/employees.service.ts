import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateEmployeeDto, LeaveEmployeeDto, UpdateEmployeeDto } from './dto';
import { checkPermission } from '../common/guards/permissions.guard';
import {
  RolePermissions,
  normalizePermissions,
  stripAdminModuleFromPermissions,
} from '../common/config/permissions.config';
import {
  HrScopeService,
  inScope,
} from '../common/hr-scope/hr-scope.service';

// Домейн за генерираните имейли за вход на служители без достъп. Никой не
// праща поща дотам; сменя се от Администрация, когато се дава достъп.
const NO_ACCESS_EMAIL_DOMAIN = 'noaccess.cortanasoft.com';

function emailSlug(s: string): string {
  const map: Record<string, string> = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i',
    й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's',
    т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sht',
    ъ: 'a', ь: 'y', ю: 'yu', я: 'ya',
  };
  const out = s
    .toLowerCase()
    .split('')
    .map((ch) => map[ch] ?? ch)
    .join('')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 20);
  return out || 'user';
}

const USER_COMPANY_INCLUDE = {
  user: {
    select: {
      id: true,
      email: true,
      firstName: true,
      middleName: true,
      lastName: true,
      phone: true,
      isActive: true,
      loginEnabled: true,
      createdAt: true,
      updatedAt: true,
      // за „Напусна": тенант може да деактивира само човек, който е единствено в неговата фирма
      _count: { select: { userCompanies: true } },
    },
  },
  role: {
    select: {
      id: true,
      name: true,
      description: true,
    },
  },
  position: {
    select: { id: true, name: true, hourlyRate: true },
  },
};

// Next yearly occurrence of a date on or after `todayKey` (YYYY-MM-DD).
// 29 February falls on the 28th in a non-leap year.
export function nextOccurrence(
  date: Date,
  todayKey: string,
): { key: string; year: number } {
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const build = (year: number) => {
    const d = new Date(Date.UTC(year, month, day));
    // Overflowed into March → the year has no 29 February
    if (d.getUTCMonth() !== month) d.setUTCDate(0);
    return d.toISOString().slice(0, 10);
  };
  const year = Number(todayKey.slice(0, 4));
  const thisYear = build(year);
  return thisYear >= todayKey
    ? { key: thisYear, year }
    : { key: build(year + 1), year: year + 1 };
}

const daysBetween = (fromKey: string, toKey: string) =>
  Math.round(
    (new Date(toKey + 'T00:00:00.000Z').getTime() -
      new Date(fromKey + 'T00:00:00.000Z').getTime()) /
      86_400_000,
  );

// `withPersonal`: the birth date is personal data and goes only to whoever
// manages employees (hr.employees edit), never to the plain employee list
function mapUserCompany(
  uc: any,
  defaultVacationDays: number,
  withPersonal = false,
) {
  return {
    id: uc.user.id,
    // Имейлът за вход се показва само на потребител с достъп; за служител без
    // достъп е генериран и няма смисъл за фирмата — тя вижда workEmail.
    email: uc.user.loginEnabled ? uc.user.email : null,
    workEmail: uc.workEmail ?? null,
    firstName: uc.user.firstName,
    middleName: uc.user.middleName ?? null,
    lastName: uc.user.lastName,
    phone: uc.user.phone ?? null,
    isActive: uc.user.isActive,
    loginEnabled: uc.user.loginEnabled,
    hireDate: uc.hireDate ?? null,
    ...(withPersonal ? { birthDate: uc.birthDate ?? null } : {}),
    leftAt: uc.leftAt ?? null,
    // false = човекът е и в друга фирма → напускане/връщане само през Администрация
    canDeactivate: (uc.user._count?.userCompanies ?? 1) === 1,
    role: uc.role,
    isDefault: uc.isDefault,
    // Индивидуални дни отпуск (override) и ефективните: индивидуалните, иначе фирмените
    maxVacationDays: uc.maxVacationDays,
    effectiveVacationDays: uc.maxVacationDays ?? defaultVacationDays,
    position: uc.position ? { id: uc.position.id, name: uc.position.name } : null,
    // Лична ставка (override) и ефективната: личната, иначе тази на позицията
    hourlyRate: uc.hourlyRate != null ? Number(uc.hourlyRate) : null,
    effectiveHourlyRate:
      uc.hourlyRate != null
        ? Number(uc.hourlyRate)
        : uc.position?.hourlyRate != null
          ? Number(uc.position.hourlyRate)
          : null,
    createdAt: uc.user.createdAt,
    updatedAt: uc.user.updatedAt,
  };
}

@Injectable()
export class EmployeesService {
  constructor(
    private prisma: PrismaService,
    private hrScope: HrScopeService,
  ) {}

  private async hasRight(
    companyId: string,
    userId: string,
    page: string,
    action: 'view' | 'edit',
  ): Promise<boolean> {
    const uc = await this.prisma.userCompany.findFirst({
      where: { companyId, userId },
      select: { role: { select: { permissions: true } } },
    });
    return checkPermission(
      uc?.role?.permissions as unknown as RolePermissions,
      'hr',
      page,
      action,
    );
  }

  /**
   * Changes whose data a person sees. Nobody changes their own level —
   * otherwise a manager with this right could simply give themselves "all".
   */
  async setAccessLevel(
    companyId: string,
    userId: string,
    level: 'ALL' | 'TEAM' | 'DIRECT' | 'SELF',
    actorId: string,
  ) {
    if (userId === actorId) {
      throw new BadRequestException(
        'Не можете да сменяте собственото си ниво на достъп.',
      );
    }
    const userCompany = await this.prisma.userCompany.findFirst({
      where: { companyId, userId },
      select: { id: true },
    });
    if (!userCompany) {
      throw new NotFoundException('Employee not found in this company');
    }
    await this.prisma.userCompany.update({
      where: { id: userCompany.id },
      data: { hrScope: level },
    });
    return this.orgChart(companyId, actorId);
  }

  /**
   * Everything one person can reach: the role (which decides the pages and
   * actions — set by the platform) and the people whose data they see.
   * The client draws it as that person's own sidebar.
   */
  async accessOf(companyId: string, userId: string) {
    const uc = await this.prisma.userCompany.findFirst({
      where: { companyId, userId },
      select: {
        hrScope: true,
        role: { select: { name: true, permissions: true } },
        user: { select: { loginEnabled: true, isActive: true } },
        company: { select: { role: true } },
      },
    });
    if (!uc) throw new NotFoundException('Employee not found in this company');

    const tree = await this.hrScope.loadTree(companyId);
    const scope = this.hrScope.scopeIn(tree, userId);
    let permissions = normalizePermissions(
      uc.role.permissions as unknown as RolePermissions,
    );
    // Same as at login: the platform's admin section exists only in the
    // owner company
    if (uc.company.role !== 'OWNER') {
      permissions = stripAdminModuleFromPermissions(permissions);
    }
    return {
      roleName: uc.role.name,
      loginEnabled: uc.user.loginEnabled && uc.user.isActive,
      hrScope: uc.hrScope,
      // null = everyone in the company
      visibleUserIds: scope.all ? null : scope.userIds,
      permissions,
    };
  }

  /** Whoever may edit employees also sees their birth dates */
  private async managesEmployees(
    companyId: string,
    viewerId?: string,
  ): Promise<boolean> {
    if (!viewerId) return false;
    const uc = await this.prisma.userCompany.findFirst({
      where: { companyId, userId: viewerId },
      select: { role: { select: { permissions: true } } },
    });
    return checkPermission(
      uc?.role?.permissions as unknown as RolePermissions,
      'hr',
      'employees',
      'edit',
    );
  }

  async findAll(companyId: string, viewerId?: string) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    const userCompanies = await this.prisma.userCompany.findMany({
      where: { companyId },
      include: USER_COMPANY_INCLUDE,
      orderBy: {
        user: {
          firstName: 'asc',
        },
      },
    });

    return {
      data: await (async () => {
        const withPersonal = await this.managesEmployees(companyId, viewerId);
        // The list feeds pickers across the app, so everyone stays in it —
        // but pay and personal data of people outside the viewer's scope
        // do not travel with it
        const scope = viewerId
          ? await this.hrScope.resolve(companyId, viewerId)
          : { all: true as const };
        return userCompanies.map((uc) => {
          const visible = inScope(scope, uc.userId);
          const row = mapUserCompany(
            uc,
            company.defaultAnnualLeaveDays,
            withPersonal && visible,
          );
          return visible
            ? row
            : { ...row, hourlyRate: null, effectiveHourlyRate: null };
        });
      })(),
      meta: {
        total: userCompanies.length,
      },
    };
  }

  async findOne(companyId: string, userId: string, viewerId?: string) {
    const userCompany = await this.prisma.userCompany.findFirst({
      where: { companyId, userId },
      include: USER_COMPANY_INCLUDE,
    });

    if (!userCompany) {
      throw new NotFoundException('Employee not found in this company');
    }

    return mapUserCompany(
      userCompany,
      await this.defaultVacationDays(companyId),
      await this.managesEmployees(companyId, viewerId),
    );
  }

  async update(companyId: string, userId: string, data: UpdateEmployeeDto) {
    const userCompany = await this.prisma.userCompany.findFirst({
      where: { companyId, userId },
    });

    if (!userCompany) {
      throw new NotFoundException('Employee not found in this company');
    }

    if (data.positionId) {
      const position = await this.prisma.position.findFirst({
        where: { id: data.positionId, companyId },
        select: { id: true },
      });
      if (!position) throw new BadRequestException('Позицията не е от тази компания');
    }

    // Лични данни (на човека, не на фирмата): фирмата ги редактира само за
    // служител без достъп. За потребител с достъп идват от Администрация.
    const personal: Prisma.UserUpdateInput = {};
    if (data.firstName !== undefined) personal.firstName = data.firstName;
    if (data.lastName !== undefined) personal.lastName = data.lastName;
    if (data.middleName !== undefined) personal.middleName = data.middleName || null;
    if (data.phone !== undefined) personal.phone = data.phone || null;
    if (Object.keys(personal).length > 0) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { loginEnabled: true },
      });
      if (user?.loginEnabled) {
        throw new BadRequestException(
          'Личните данни на потребител с достъп се редактират от Администрация',
        );
      }
      if (personal.firstName === '' || personal.lastName === '') {
        throw new BadRequestException('Името и фамилията са задължителни');
      }
      await this.prisma.user.update({ where: { id: userId }, data: personal });
    }

    if (data.workEmail) {
      await this.assertWorkEmailFree(companyId, data.workEmail, userCompany.id);
    }

    const updated = await this.prisma.userCompany.update({
      where: { id: userCompany.id },
      data: {
        // null = изчисти индивидуалната стойност → важи фирменият дефолт
        ...(data.maxVacationDays !== undefined ? { maxVacationDays: data.maxVacationDays } : {}),
        ...(data.positionId !== undefined ? { positionId: data.positionId } : {}),
        ...(data.hourlyRate !== undefined ? { hourlyRate: data.hourlyRate } : {}),
        ...(data.workEmail !== undefined ? { workEmail: data.workEmail || null } : {}),
        ...(data.hireDate !== undefined
          ? { hireDate: data.hireDate ? new Date(data.hireDate) : null }
          : {}),
        ...(data.birthDate !== undefined
          ? { birthDate: data.birthDate ? new Date(data.birthDate) : null }
          : {}),
      },
      include: USER_COMPANY_INCLUDE,
    });

    // Reached only with hr.employees edit, so the birth date goes back too
    return mapUserCompany(
      updated,
      await this.defaultVacationDays(companyId),
      true,
    );
  }

  /**
   * Служител без достъп: фирмата го създава сама за присъствия/заплати.
   * Имейлът за вход и паролата се генерират тук и никой не ги знае;
   * loginEnabled=false се слага тук и не се приема от клиента. Ролята е тази
   * по подразбиране на фирмата — без значение, докато няма вход; при даване
   * на достъп Администрация избира истинската.
   */
  async create(companyId: string, dto: CreateEmployeeDto) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { id: true, defaultAnnualLeaveDays: true },
    });
    if (!company) throw new NotFoundException('Company not found');

    const role =
      (await this.prisma.role.findFirst({
        where: { companyId, isDefault: true },
        select: { id: true },
      })) ??
      (await this.prisma.role.findFirst({
        where: { companyId },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      }));
    if (!role) {
      throw new BadRequestException('Фирмата няма нито една роля');
    }

    if (dto.positionId) {
      const position = await this.prisma.position.findFirst({
        where: { id: dto.positionId, companyId },
        select: { id: true },
      });
      if (!position) throw new BadRequestException('Позицията не е от тази компания');
    }

    if (dto.workEmail) {
      await this.assertWorkEmailFree(companyId, dto.workEmail);
    }

    // Парола, която никой не знае — при даване на достъп се задава нова
    const password = await bcrypt.hash(randomBytes(32).toString('hex'), 10);
    const email = await this.generateNoAccessEmail(dto.firstName, dto.lastName);

    const created = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email,
          password,
          firstName: dto.firstName,
          middleName: dto.middleName || null,
          lastName: dto.lastName,
          phone: dto.phone || null,
          isActive: true,
          loginEnabled: false,
        },
        select: { id: true },
      });
      return tx.userCompany.create({
        data: {
          userId: user.id,
          companyId,
          roleId: role.id,
          isDefault: true,
          positionId: dto.positionId || null,
          workEmail: dto.workEmail || null,
          hireDate: dto.hireDate ? new Date(dto.hireDate) : null,
          birthDate: dto.birthDate ? new Date(dto.birthDate) : null,
        },
        include: USER_COMPANY_INCLUDE,
      });
    });

    return mapUserCompany(created, company.defaultAnnualLeaveDays);
  }

  /**
   * „Напусна": isActive=false (така го скриват всички екрани, както при
   * деактивиран потребител) + leftAt за информация. Само ако човекът е
   * единствено в тази фирма — isActive е глобален и тенант не бива да гаси
   * достъпа му до друга фирма.
   */
  async leave(companyId: string, userId: string, dto: LeaveEmployeeDto, actorId: string) {
    // Marking yourself as left turns off your own login on the spot, and a
    // company with a single administrator would be locked out for good.
    if (userId === actorId) {
      throw new BadRequestException(
        'Не можете да отбележите себе си като напуснал. Това трябва да го направи друг администратор.',
      );
    }
    const userCompany = await this.requireSoleMembership(companyId, userId);
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { isActive: false } });
      await tx.trustedDevice.deleteMany({ where: { userId } });
      return tx.userCompany.update({
        where: { id: userCompany.id },
        data: { leftAt: dto.leftAt ? new Date(dto.leftAt) : new Date() },
        include: USER_COMPANY_INCLUDE,
      });
    });
    return mapUserCompany(updated, await this.defaultVacationDays(companyId));
  }

  /** „Върни на работа": обратното на leave. */
  async returnToWork(companyId: string, userId: string) {
    const userCompany = await this.requireSoleMembership(companyId, userId);
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { isActive: true } });
      return tx.userCompany.update({
        where: { id: userCompany.id },
        data: { leftAt: null },
        include: USER_COMPANY_INCLUDE,
      });
    });
    return mapUserCompany(updated, await this.defaultVacationDays(companyId));
  }

  /**
   * Direct manager given as a user id → the membership row it points to.
   * The manager must be another employee of the same company and must not
   * report (directly or up the chain) to the employee being edited.
   */
  private async resolveManager(
    companyId: string,
    managerUserId: string | null | undefined,
    selfUserCompanyId?: string,
  ): Promise<string | null> {
    if (!managerUserId) return null;
    const manager = await this.prisma.userCompany.findFirst({
      where: { companyId, userId: managerUserId },
      select: { id: true, managerId: true },
    });
    if (!manager) {
      throw new BadRequestException('Ръководителят не е от тази компания');
    }
    if (!selfUserCompanyId) return manager.id;
    if (manager.id === selfUserCompanyId) {
      throw new BadRequestException(
        'Служителят не може да е ръководител на себе си',
      );
    }
    let cursor = manager.managerId;
    for (let i = 0; cursor && i < 200; i++) {
      if (cursor === selfUserCompanyId) {
        throw new BadRequestException(
          'Избраният ръководител е подчинен на този служител',
        );
      }
      const next = await this.prisma.userCompany.findFirst({
        where: { id: cursor, companyId },
        select: { managerId: true },
      });
      cursor = next?.managerId ?? null;
    }
    return manager.id;
  }

  /** Sets (or clears, with null) the direct manager — called from the org chart */
  async setManager(
    companyId: string,
    userId: string,
    managerUserId: string | null,
    actorId?: string,
  ) {
    const userCompany = await this.prisma.userCompany.findFirst({
      where: { companyId, userId },
      select: { id: true },
    });
    if (!userCompany) {
      throw new NotFoundException('Employee not found in this company');
    }
    const managerId = await this.resolveManager(
      companyId,
      managerUserId,
      userCompany.id,
    );
    await this.prisma.userCompany.update({
      where: { id: userCompany.id },
      data: { managerId },
    });
    return this.orgChart(companyId, actorId);
  }

  /**
   * Upcoming birthdays and work anniversaries of the active employees for
   * the next `days` days. A birthday carries day and month only — the year
   * (and so the age) never leaves the server.
   */
  async celebrations(companyId: string, todayKey: string, days = 30) {
    const members = await this.prisma.userCompany.findMany({
      where: {
        companyId,
        user: { isActive: true },
        OR: [{ birthDate: { not: null } }, { hireDate: { not: null } }],
      },
      select: {
        birthDate: true,
        hireDate: true,
        position: { select: { name: true } },
        user: { select: { id: true, firstName: true, lastName: true } },
      },
    });

    const items: {
      userId: string;
      firstName: string;
      lastName: string;
      position: string | null;
      kind: 'BIRTHDAY' | 'ANNIVERSARY';
      date: string;
      daysUntil: number;
      years: number | null;
    }[] = [];
    for (const m of members) {
      const base = {
        userId: m.user.id,
        firstName: m.user.firstName,
        lastName: m.user.lastName,
        position: m.position?.name ?? null,
      };
      if (m.birthDate) {
        const next = nextOccurrence(m.birthDate, todayKey);
        const daysUntil = daysBetween(todayKey, next.key);
        if (daysUntil <= days) {
          items.push({ ...base, kind: 'BIRTHDAY', date: next.key, daysUntil, years: null });
        }
      }
      if (m.hireDate) {
        const next = nextOccurrence(m.hireDate, todayKey);
        const daysUntil = daysBetween(todayKey, next.key);
        const years = next.year - m.hireDate.getUTCFullYear();
        // The hire day itself is not an anniversary
        if (daysUntil <= days && years >= 1) {
          items.push({ ...base, kind: 'ANNIVERSARY', date: next.key, daysUntil, years });
        }
      }
    }
    return items.sort(
      (a, b) =>
        a.daysUntil - b.daysUntil || a.firstName.localeCompare(b.firstName),
    );
  }

  /**
   * Data for the org chart: the active people with their direct manager and
   * the departments with parent, manager and members. Names and positions
   * only — no pay, no contact details — so the right can go to everyone.
   */
  async orgChart(companyId: string, viewerId?: string) {
    // The access level of each person is shown only to whoever manages them
    const withLevels = viewerId
      ? await this.hasRight(companyId, viewerId, 'accessLevels', 'view')
      : false;
    const [members, departments] = await Promise.all([
      this.prisma.userCompany.findMany({
        where: { companyId, user: { isActive: true } },
        select: {
          hrScope: true,
          position: { select: { name: true } },
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              loginEnabled: true,
            },
          },
          manager: {
            select: { user: { select: { id: true, isActive: true } } },
          },
        },
        orderBy: [{ user: { firstName: 'asc' } }, { user: { lastName: 'asc' } }],
      }),
      this.prisma.department.findMany({
        where: { companyId, isActive: true },
        select: {
          id: true,
          name: true,
          parentId: true,
          managerId: true,
          members: { select: { userId: true, isHead: true } },
        },
        orderBy: { name: 'asc' },
      }),
    ]);
    return {
      people: members.map((m) => ({
        id: m.user.id,
        firstName: m.user.firstName,
        lastName: m.user.lastName,
        position: m.position?.name ?? null,
        // A manager who has left is not on the chart — the person moves to the top
        managerId: m.manager?.user.isActive ? m.manager.user.id : null,
        ...(withLevels
          ? { hrScope: m.hrScope, loginEnabled: m.user.loginEnabled }
          : {}),
      })),
      departments,
    };
  }

  private async requireSoleMembership(companyId: string, userId: string) {
    const userCompany = await this.prisma.userCompany.findFirst({
      where: { companyId, userId },
      select: {
        id: true,
        user: {
          select: {
            _count: { select: { userCompanies: true } },
          },
        },
      },
    });
    if (!userCompany) {
      throw new NotFoundException('Employee not found in this company');
    }
    if (userCompany.user._count.userCompanies > 1) {
      throw new BadRequestException(
        'Потребителят е и в друга фирма. Свържете се със СВ Софт.',
      );
    }
    return userCompany;
  }

  private async assertWorkEmailFree(
    companyId: string,
    workEmail: string,
    exceptUserCompanyId?: string,
  ) {
    const taken = await this.prisma.userCompany.findFirst({
      where: {
        companyId,
        workEmail,
        ...(exceptUserCompanyId ? { id: { not: exceptUserCompanyId } } : {}),
      },
      select: { id: true },
    });
    if (taken) {
      throw new ConflictException('Служебният имейл вече се използва във фирмата');
    }
  }

  private async generateNoAccessEmail(firstName: string, lastName: string) {
    const base = `${emailSlug(firstName)}.${emailSlug(lastName)}`;
    for (let i = 0; i < 5; i++) {
      const email = `${base}.${randomBytes(3).toString('hex')}@${NO_ACCESS_EMAIL_DOMAIN}`;
      const exists = await this.prisma.user.findUnique({
        where: { email },
        select: { id: true },
      });
      if (!exists) return email;
    }
    throw new ConflictException('Не успяхме да генерираме уникален имейл');
  }

  private async defaultVacationDays(companyId: string): Promise<number> {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { defaultAnnualLeaveDays: true },
    });
    return company?.defaultAnnualLeaveDays ?? 20;
  }
}
