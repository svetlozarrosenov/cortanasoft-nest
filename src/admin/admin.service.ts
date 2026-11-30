import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { parse } from 'csv-parse/sync';
import { PrismaService } from '../prisma/prisma.service';
import { CreateCompanyDto } from './dto/create-company.dto';
import { UpdateCompanyDto } from './dto/update-company.dto';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { CreateRoleDto } from './dto/create-role.dto';
import { UpdateRoleDto } from './dto/update-role.dto';
import { CreateApiKeyDto } from './dto/create-api-key.dto';
import { CreateIntegrationWebhookDto } from './dto/create-integration-webhook.dto';
import { UpdateIntegrationWebhookDto } from './dto/update-integration-webhook.dto';
import { CompanyRole, Prisma } from '@prisma/client';
import {
  createEmptyPermissions,
  stripAdminModuleFromPermissions,
  RolePermissions,
} from '../common/config/permissions.config';

// Helper type for company assignment in DTOs
interface UserCompanyAssignmentData {
  companyId: string;
  roleId: string;
  isDefault?: boolean;
  partnerCustomerId?: string | null;
}

@Injectable()
export class AdminService {
  constructor(private prisma: PrismaService) {}

  // ==================== Companies ====================

  async findAllCompanies() {
    return this.prisma.company.findMany({
      include: {
        currency: true,
        userCompanies: {
          include: {
            user: {
              select: {
                id: true,
                email: true,
                firstName: true,
                lastName: true,
                middleName: true,
                phone: true,
                loginEnabled: true,
                isActive: true,
              },
            },
            role: true,
          },
        },
        _count: {
          select: {
            userCompanies: true,
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
  }

  async findCompanyById(id: string) {
    const company = await this.prisma.company.findUnique({
      where: { id },
      include: {
        country: true,
        currency: true,
        settlement: true,
        userCompanies: {
          include: {
            user: {
              select: {
                id: true,
                email: true,
                firstName: true,
                lastName: true,
                middleName: true,
                phone: true,
                loginEnabled: true,
                isActive: true,
              },
            },
            role: true,
          },
        },
      },
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    return company;
  }

  async createCompany(dto: CreateCompanyDto) {
    // Проверка за дублиран ЕИК
    const existingEik = await this.prisma.company.findUnique({
      where: { eik: dto.eik },
    });

    if (existingEik) {
      throw new BadRequestException('Компания с този ЕИК вече съществува');
    }

    // Проверка за дублиран ДДС номер (ако е подаден)
    if (dto.vatNumber) {
      const existingVat = await this.prisma.company.findUnique({
        where: { vatNumber: dto.vatNumber },
      });

      if (existingVat) {
        throw new BadRequestException(
          'Компания с този ДДС номер вече съществува',
        );
      }
    }

    // Не позволяваме създаване на OWNER компания
    if (dto.role === CompanyRole.OWNER) {
      throw new ForbiddenException('Cannot create company with OWNER role');
    }

    return this.prisma.company.create({
      data: {
        name: dto.name,
        eik: dto.eik,
        vatNumber: dto.vatNumber,
        address: dto.address,
        city: dto.city,
        postalCode: dto.postalCode,
        countryId: dto.countryId,
        settlementId: dto.settlementId,
        molName: dto.molName,
        phone: dto.phone,
        email: dto.email,
        website: dto.website,
        bankName: dto.bankName,
        iban: dto.iban,
        bic: dto.bic,
        currencyId: dto.currencyId,
        invoiceDefaultStartNumber: dto.invoiceDefaultStartNumber,
        proformaDefaultStartNumber: dto.proformaDefaultStartNumber,
        pushNotificationsEnabled: dto.pushNotificationsEnabled,
        enableReviewStatus: dto.enableReviewStatus,
        role: dto.role || CompanyRole.CLIENT,
        isActive: dto.isActive ?? true,
      },
      include: {
        country: true,
        currency: true,
        settlement: true,
      },
    });
  }

  async updateCompany(id: string, dto: UpdateCompanyDto) {
    const company = await this.prisma.company.findUnique({
      where: { id },
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    // Не позволяваме промяна на OWNER компания към CLIENT
    if (company.role === CompanyRole.OWNER && dto.role === CompanyRole.CLIENT) {
      throw new ForbiddenException('Cannot change OWNER company to CLIENT');
    }

    // Не позволяваме промяна на CLIENT към OWNER
    if (company.role === CompanyRole.CLIENT && dto.role === CompanyRole.OWNER) {
      throw new ForbiddenException('Cannot change CLIENT company to OWNER');
    }

    // OWNER фирмата (СВ Софт) не се деактивира — би заключила администрацията
    if (company.role === CompanyRole.OWNER && dto.isActive === false) {
      throw new ForbiddenException('Cannot deactivate OWNER company');
    }

    // Проверка за дублиран ЕИК (ако е подаден и е различен)
    if (dto.eik && dto.eik !== company.eik) {
      const existingEik = await this.prisma.company.findUnique({
        where: { eik: dto.eik },
      });

      if (existingEik) {
        throw new BadRequestException('Компания с този ЕИК вече съществува');
      }
    }

    // Проверка за дублиран ДДС номер (ако е подаден и е различен)
    if (dto.vatNumber && dto.vatNumber !== company.vatNumber) {
      const existingVat = await this.prisma.company.findUnique({
        where: { vatNumber: dto.vatNumber },
      });

      if (existingVat) {
        throw new BadRequestException(
          'Компания с този ДДС номер вече съществува',
        );
      }
    }

    return this.prisma.company.update({
      where: { id },
      data: {
        name: dto.name,
        eik: dto.eik,
        vatNumber: dto.vatNumber,
        address: dto.address,
        city: dto.city,
        postalCode: dto.postalCode,
        countryId: dto.countryId,
        settlementId: dto.settlementId,
        molName: dto.molName,
        phone: dto.phone,
        email: dto.email,
        website: dto.website,
        bankName: dto.bankName,
        iban: dto.iban,
        bic: dto.bic,
        currencyId: dto.currencyId,
        logoUrl: dto.logoUrl,
        // '' от формата = изчистване → NULL (лилавото на Cortana)
        ...(dto.pdfAccentColor !== undefined
          ? {
              pdfAccentColor: dto.pdfAccentColor
                ? dto.pdfAccentColor.toLowerCase()
                : null,
            }
          : {}),
        showCortanaBranding: dto.showCortanaBranding,
        invoiceTemplateKey: dto.invoiceTemplateKey,
        offerTemplateKey: dto.offerTemplateKey,
        stockReceiptTemplateKey: dto.stockReceiptTemplateKey,
        acceptanceProtocolTemplateKey: dto.acceptanceProtocolTemplateKey,
        ascertainmentProtocolTemplateKey: dto.ascertainmentProtocolTemplateKey,
        invoiceDefaultStartNumber: dto.invoiceDefaultStartNumber,
        proformaDefaultStartNumber: dto.proformaDefaultStartNumber,
        // Формата ги праща от самото начало, но никога не са се записвали —
        // push известията оставаха изключени за всяка фирма.
        pushNotificationsEnabled: dto.pushNotificationsEnabled,
        enableReviewStatus: dto.enableReviewStatus,
        role: dto.role,
        isActive: dto.isActive,
      },
      include: {
        country: true,
        currency: true,
        settlement: true,
      },
    });
  }

  async deleteCompany(id: string) {
    const company = await this.prisma.company.findUnique({
      where: { id },
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    // Не позволяваме изтриване на OWNER компания
    if (company.role === CompanyRole.OWNER) {
      throw new ForbiddenException('Cannot delete OWNER company');
    }

    return this.prisma.company.delete({
      where: { id },
    });
  }

  // ==================== Users ====================

  async findAllUsers() {
    return this.prisma.user.findMany({
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        middleName: true,
        phone: true,
        loginEnabled: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
        userCompanies: {
          include: {
            company: {
              select: {
                id: true,
                name: true,
                eik: true,
                role: true,
              },
            },
            role: true,
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
  }

  async findUserById(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        middleName: true,
        phone: true,
        loginEnabled: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
        userCompanies: {
          include: {
            company: {
              select: {
                id: true,
                name: true,
                eik: true,
                role: true,
              },
            },
            role: true,
          },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user;
  }

  async createUser(dto: CreateUserDto) {
    const existingEmail = await this.prisma.user.findUnique({
      where: { email: dto.email },
    });

    if (existingEmail) {
      throw new BadRequestException('A user with this email already exists');
    }

    const hashedPassword = await bcrypt.hash(dto.password, 10);

    const user = await this.prisma.user.create({
      data: {
        email: dto.email,
        password: hashedPassword,
        firstName: dto.firstName,
        lastName: dto.lastName,
        middleName: dto.middleName || null,
        phone: dto.phone || null,
        isActive: dto.isActive ?? true,
        loginEnabled: dto.loginEnabled ?? true,
        // Нов потребител с 2FA: QR при първия вход
        twoFactorMode: dto.twoFactorRequired ? 'NOT_SETUP' : 'NOT_REQUIRED',
      },
    });

    // Добавяне на потребителя към компании
    if (dto.companies && dto.companies.length > 0) {
      for (const c of dto.companies as UserCompanyAssignmentData[]) {
        if (c.partnerCustomerId) {
          await this.validatePartnerCustomer(c.companyId, c.partnerCustomerId);
        }
      }
      await this.prisma.userCompany.createMany({
        data: dto.companies.map((c: UserCompanyAssignmentData) => ({
          userId: user.id,
          companyId: c.companyId,
          roleId: c.roleId,
          isDefault: c.isDefault ?? false,
          partnerCustomerId: c.partnerCustomerId || null,
        })),
      });
    }

    return this.findUserById(user.id);
  }

  async updateUser(id: string, dto: UpdateUserDto) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: {
        userCompanies: {
          include: {
            company: true,
          },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Проверка дали потребителят е в OWNER компания (platform owner)
    const isOwnerCompanyUser = user.userCompanies.some(
      (uc) => uc.company.role === 'OWNER',
    );

    // Не позволяваме деактивиране на потребител от OWNER компания
    if (isOwnerCompanyUser && dto.isActive === false) {
      throw new ForbiddenException('Cannot deactivate a platform owner user');
    }

    if (dto.email && dto.email !== user.email) {
      const existingEmail = await this.prisma.user.findUnique({
        where: { email: dto.email },
      });

      if (existingEmail) {
        throw new BadRequestException('A user with this email already exists');
      }
    }

    const updateData: any = {
      email: dto.email,
      firstName: dto.firstName,
      lastName: dto.lastName,
      isActive: dto.isActive,
    };
    // Незадължителни: пропуснато поле не пипа стойността, празно → NULL
    if (dto.middleName !== undefined) {
      updateData.middleName = dto.middleName || null;
    }
    if (dto.phone !== undefined) {
      updateData.phone = dto.phone || null;
    }

    if (dto.password) {
      updateData.password = await bcrypt.hash(dto.password, 10);
    }

    // Достъп до системата. Изключване → сесиите му умират (JwtStrategy) и
    // запомнените устройства се трият. Включване → паролата остава
    // генерираната неизвестна, докато не се зададе тук или с welcome имейла.
    if (dto.loginEnabled !== undefined) {
      updateData.loginEnabled = dto.loginEnabled;
      if (dto.loginEnabled === false) {
        await this.prisma.trustedDevice.deleteMany({ where: { userId: id } });
      }
    }

    // Двуфакторна автентикация: включване → чака записване на ключ (QR при
    // следващия вход); изключване → без 2FA, ключът и запомнените устройства
    // се трият, така че повторно включване = нов ключ (напр. загубен телефон).
    if (
      dto.twoFactorRequired === true &&
      user.twoFactorMode === 'NOT_REQUIRED'
    ) {
      updateData.twoFactorMode = 'NOT_SETUP';
      updateData.twoFactorSecret = null;
      updateData.twoFactorEnabledAt = null;
    } else if (
      dto.twoFactorRequired === false &&
      user.twoFactorMode !== 'NOT_REQUIRED'
    ) {
      updateData.twoFactorMode = 'NOT_REQUIRED';
      updateData.twoFactorSecret = null;
      updateData.twoFactorEnabledAt = null;
      await this.prisma.trustedDevice.deleteMany({ where: { userId: id } });
      await this.prisma.twoFactorChallenge.deleteMany({
        where: { userId: id },
      });
    }

    // Обновяване на user данните
    await this.prisma.user.update({
      where: { id },
      data: updateData,
    });

    // Обновяване на компаниите ако има промяна
    if (dto.companies) {
      // Изтриваме текущите връзки (без тези към OWNER компания ако е потребител на OWNER компания)
      if (isOwnerCompanyUser) {
        await this.prisma.userCompany.deleteMany({
          where: {
            userId: id,
            company: {
              role: 'CLIENT',
            },
          },
        });
      } else {
        await this.prisma.userCompany.deleteMany({
          where: { userId: id },
        });
      }

      // Създаваме новите връзки
      const companiesToAdd = isOwnerCompanyUser
        ? dto.companies.filter((c: UserCompanyAssignmentData) => {
            const existingOwnerCompany = user.userCompanies.find(
              (uc) => uc.company.role === 'OWNER',
            );
            return c.companyId !== existingOwnerCompany?.companyId;
          })
        : dto.companies;

      if (companiesToAdd.length > 0) {
        for (const c of companiesToAdd as UserCompanyAssignmentData[]) {
          if (c.partnerCustomerId) {
            await this.validatePartnerCustomer(
              c.companyId,
              c.partnerCustomerId,
            );
          }
        }
        await this.prisma.userCompany.createMany({
          data: companiesToAdd.map((c: UserCompanyAssignmentData) => ({
            userId: id,
            companyId: c.companyId,
            roleId: c.roleId,
            isDefault: c.isDefault ?? false,
            // Връзките се трият и пресъздават при update — без това поле
            // партньорската асоциация би се губила при всяка редакция
            partnerCustomerId: c.partnerCustomerId || null,
          })),
        });
      }
    }

    return this.findUserById(id);
  }

  async deleteUser(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: {
        userCompanies: {
          include: {
            company: true,
          },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Не позволяваме изтриване на потребител от OWNER компания
    const isOwnerCompanyUser = user.userCompanies.some(
      (uc) => uc.company.role === 'OWNER',
    );
    if (isOwnerCompanyUser) {
      throw new ForbiddenException('Cannot delete a platform owner user');
    }

    // Не позволяваме изтриване на потребител, който е асоцииран с компания
    if (user.userCompanies.length > 0) {
      const companyNames = user.userCompanies
        .map((uc) => uc.company.name)
        .join(', ');
      throw new ForbiddenException(
        `Потребителят е асоцииран с компании: ${companyNames}. Първо го премахнете от всички компании.`,
      );
    }

    // An employment dossier has to be kept long after the person has left,
    // and it points at this account: with the account gone, nobody could
    // tell whose documents they are. Such a person is marked as left instead.
    const [issued, submitted] = await Promise.all([
      this.prisma.employeeRecordRecipient.count({ where: { userId: id } }),
      this.prisma.employeeSubmission.count({ where: { userId: id } }),
    ]);
    if (issued + submitted > 0) {
      throw new ForbiddenException(
        'Потребителят има документи в трудово досие и не може да бъде изтрит. Маркирайте го като напуснал.',
      );
    }

    return this.prisma.user.delete({
      where: { id },
    });
  }

  // ==================== Roles ====================

  async findRolesByCompany(companyId: string) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    return this.prisma.role.findMany({
      where: { companyId },
      include: {
        _count: {
          select: {
            userCompanies: true,
          },
        },
      },
      orderBy: { name: 'asc' },
    });
  }

  async findRoleById(id: string) {
    const role = await this.prisma.role.findUnique({
      where: { id },
      include: {
        company: {
          select: {
            id: true,
            name: true,
          },
        },
        _count: {
          select: {
            userCompanies: true,
          },
        },
      },
    });

    if (!role) {
      throw new NotFoundException('Role not found');
    }

    return role;
  }

  async createRole(dto: CreateRoleDto) {
    // Проверка дали компанията съществува
    const company = await this.prisma.company.findUnique({
      where: { id: dto.companyId },
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    // Проверка за дублирано име на роля в компанията
    const existingRole = await this.prisma.role.findUnique({
      where: {
        companyId_name: {
          companyId: dto.companyId,
          name: dto.name,
        },
      },
    });

    if (existingRole) {
      throw new BadRequestException(
        'Роля с това име вече съществува в тази компания',
      );
    }

    // Ако не са подадени permissions, създаваме празни
    let permissions = dto.permissions || createEmptyPermissions();

    // За клиентски компании премахваме admin модула от permissions
    // Само OWNER компании могат да имат достъп до admin модула
    if (company.role === CompanyRole.CLIENT) {
      permissions = stripAdminModuleFromPermissions(permissions);
    }

    return this.prisma.role.create({
      data: {
        name: dto.name,
        description: dto.description,
        permissions: permissions as unknown as Prisma.InputJsonValue,
        isDefault: dto.isDefault ?? false,
        notifyOnNewOrder: dto.notifyOnNewOrder ?? false,
        companyId: dto.companyId,
      },
    });
  }

  async updateRole(id: string, dto: UpdateRoleDto) {
    const role = await this.prisma.role.findUnique({
      where: { id },
      include: {
        company: true,
      },
    });

    if (!role) {
      throw new NotFoundException('Role not found');
    }

    // Проверка за дублирано име (ако е подадено ново име)
    if (dto.name && dto.name !== role.name) {
      const existingRole = await this.prisma.role.findUnique({
        where: {
          companyId_name: {
            companyId: role.companyId,
            name: dto.name,
          },
        },
      });

      if (existingRole) {
        throw new BadRequestException(
          'Роля с това име вече съществува в тази компания',
        );
      }
    }

    // За клиентски компании премахваме admin модула от permissions
    // Само OWNER компании могат да имат достъп до admin модула
    let permissions = dto.permissions;
    if (permissions && role.company.role === CompanyRole.CLIENT) {
      permissions = stripAdminModuleFromPermissions(permissions);
    }

    return this.prisma.role.update({
      where: { id },
      data: {
        name: dto.name,
        description: dto.description,
        permissions: permissions as unknown as Prisma.InputJsonValue,
        isDefault: dto.isDefault,
        notifyOnNewOrder: dto.notifyOnNewOrder,
      },
    });
  }

  async deleteRole(id: string) {
    const role = await this.prisma.role.findUnique({
      where: { id },
      include: {
        _count: {
          select: {
            userCompanies: true,
          },
        },
      },
    });

    if (!role) {
      throw new NotFoundException('Role not found');
    }

    // Проверка дали има потребители с тази роля
    if (role._count.userCompanies > 0) {
      throw new BadRequestException(
        `Не може да изтриете ролята - има ${role._count.userCompanies} потребител(и) с тази роля`,
      );
    }

    return this.prisma.role.delete({
      where: { id },
    });
  }

  // ==================== Company Users ====================

  async findUsersByCompany(companyId: string) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    return this.prisma.userCompany.findMany({
      where: { companyId },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            middleName: true,
            phone: true,
            loginEnabled: true,
            isActive: true,
            twoFactorMode: true,
            createdAt: true,
          },
        },
        role: true,
        partnerCustomer: {
          select: {
            id: true,
            type: true,
            companyName: true,
            firstName: true,
            lastName: true,
          },
        },
      },
      orderBy: {
        user: {
          firstName: 'asc',
        },
      },
    });
  }

  // Клиенти-партньори на компанията — за select-а „Партньорски акаунт" в
  // админ формата за потребител
  async findPartnersByCompany(companyId: string) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    return this.prisma.customer.findMany({
      where: { companyId, isPartner: true, isActive: true },
      select: {
        id: true,
        type: true,
        companyName: true,
        firstName: true,
        lastName: true,
        city: true,
      },
      orderBy: { companyName: 'asc' },
    });
  }

  async findUsersNotInCompany(companyId: string) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    // Намираме всички потребители, които НЕ са в тази компания
    return this.prisma.user.findMany({
      where: {
        userCompanies: {
          none: {
            companyId,
          },
        },
        isActive: true,
      },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        middleName: true,
        phone: true,
        loginEnabled: true,
        isActive: true,
        createdAt: true,
        userCompanies: {
          include: {
            company: {
              select: {
                id: true,
                name: true,
              },
            },
            role: true,
          },
        },
      },
      orderBy: {
        firstName: 'asc',
      },
    });
  }

  // Партньорският акаунт се връзва само към клиент-партньор от СЪЩАТА
  // компания — иначе customers-филтърът би сочил чужд tenant.
  private async validatePartnerCustomer(
    companyId: string,
    partnerCustomerId: string,
  ) {
    const partner = await this.prisma.customer.findFirst({
      where: { id: partnerCustomerId, companyId },
      select: { id: true, isPartner: true },
    });
    if (!partner) {
      throw new BadRequestException(
        'Избраният партньор не е намерен в тази компания',
      );
    }
    if (!partner.isPartner) {
      throw new BadRequestException(
        'Избраният клиент не е маркиран като партньор',
      );
    }
  }

  async assignUserToCompany(
    companyId: string,
    userId: string,
    roleId: string,
    isDefault?: boolean,
    partnerCustomerId?: string | null,
  ) {
    // Проверка дали компанията съществува
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    // Проверка дали потребителят съществува
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Проверка дали ролята съществува и принадлежи на компанията
    const role = await this.prisma.role.findUnique({
      where: { id: roleId },
    });

    if (!role || role.companyId !== companyId) {
      throw new BadRequestException('Invalid role for this company');
    }

    // Проверка дали потребителят вече е в компанията
    const existingAssignment = await this.prisma.userCompany.findUnique({
      where: {
        userId_companyId: {
          userId,
          companyId,
        },
      },
    });

    if (existingAssignment) {
      throw new BadRequestException('User is already assigned to this company');
    }

    if (partnerCustomerId) {
      await this.validatePartnerCustomer(companyId, partnerCustomerId);
    }

    // Създаване на връзката
    return this.prisma.userCompany.create({
      data: {
        userId,
        companyId,
        roleId,
        isDefault: isDefault ?? false,
        partnerCustomerId: partnerCustomerId || null,
      },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            middleName: true,
            phone: true,
            loginEnabled: true,
            isActive: true,
            createdAt: true,
          },
        },
        role: true,
      },
    });
  }

  async removeUserFromCompany(companyId: string, userId: string) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    // Не позволяваме премахване от OWNER компания
    if (company.role === 'OWNER') {
      throw new ForbiddenException(
        'Cannot remove users from platform owner company',
      );
    }

    const userCompany = await this.prisma.userCompany.findUnique({
      where: {
        userId_companyId: {
          userId,
          companyId,
        },
      },
    });

    if (!userCompany) {
      throw new NotFoundException('User is not assigned to this company');
    }

    return this.prisma.userCompany.delete({
      where: {
        userId_companyId: {
          userId,
          companyId,
        },
      },
    });
  }

  async updateUserCompanyRole(
    companyId: string,
    userId: string,
    roleId: string,
    partnerCustomerId?: string | null,
  ) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    // Проверка дали ролята съществува и принадлежи на компанията
    const role = await this.prisma.role.findUnique({
      where: { id: roleId },
    });

    if (!role || role.companyId !== companyId) {
      throw new BadRequestException('Invalid role for this company');
    }

    const userCompany = await this.prisma.userCompany.findUnique({
      where: {
        userId_companyId: {
          userId,
          companyId,
        },
      },
    });

    if (!userCompany) {
      throw new NotFoundException('User is not assigned to this company');
    }

    if (partnerCustomerId) {
      await this.validatePartnerCustomer(companyId, partnerCustomerId);
    }

    return this.prisma.userCompany.update({
      where: {
        userId_companyId: {
          userId,
          companyId,
        },
      },
      data: {
        roleId,
        // undefined = не пипаме; null/'' = сваляме партньорската асоциация
        ...(partnerCustomerId !== undefined && {
          partnerCustomerId: partnerCustomerId || null,
        }),
      },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            middleName: true,
            phone: true,
            loginEnabled: true,
            isActive: true,
            createdAt: true,
          },
        },
        role: true,
      },
    });
  }

  // ==================== API Keys ====================

  async findApiKeysByCompany(companyId: string) {
    return this.prisma.apiKey.findMany({
      where: { companyId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createApiKey(companyId: string, dto: CreateApiKeyDto) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });
    if (!company) {
      throw new NotFoundException('Company not found');
    }

    // Generate: cs_live_ + 40 random hex chars
    const rawKey = 'cs_live_' + crypto.randomBytes(20).toString('hex');
    const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');
    const prefix = rawKey.substring(0, 14);

    const apiKey = await this.prisma.apiKey.create({
      data: {
        name: dto.name,
        keyHash,
        prefix,
        companyId,
      },
    });

    return { apiKey, rawKey };
  }

  async deleteApiKey(companyId: string, apiKeyId: string) {
    const apiKey = await this.prisma.apiKey.findFirst({
      where: { id: apiKeyId, companyId },
    });
    if (!apiKey) {
      throw new NotFoundException('API key not found');
    }

    await this.prisma.apiKey.delete({ where: { id: apiKeyId } });
  }

  // ==================== Integration Webhooks ====================
  // Manage outbound webhook subscriptions — cortana POSTs events
  // (stock.changed, order.status_changed, …) to external shop receivers
  // signed with HMAC-SHA256. The `secret` column is the shared HMAC
  // secret; the shop side stores the same value to verify deliveries.

  async findIntegrationWebhooksByCompany(companyId: string) {
    return this.prisma.integrationWebhook.findMany({
      where: { companyId },
      orderBy: { createdAt: 'desc' },
      include: {
        _count: { select: { deliveries: true } },
      },
    });
  }

  async createIntegrationWebhook(
    companyId: string,
    dto: CreateIntegrationWebhookDto,
  ) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });
    if (!company) {
      throw new NotFoundException('Company not found');
    }

    // (provider, companyId) pair is unique by convention — one webhook
    // per external system. We don't enforce it at schema level because
    // a shop might want test + prod subscriptions with different URLs.
    return this.prisma.integrationWebhook.create({
      data: {
        companyId,
        provider: dto.provider,
        webhookUrl: dto.webhookUrl,
        secret: dto.secret,
        events: dto.events,
        isActive: dto.isActive ?? true,
      },
    });
  }

  async updateIntegrationWebhook(
    companyId: string,
    id: string,
    dto: UpdateIntegrationWebhookDto,
  ) {
    const webhook = await this.prisma.integrationWebhook.findFirst({
      where: { id, companyId },
    });
    if (!webhook) {
      throw new NotFoundException('Webhook not found');
    }
    return this.prisma.integrationWebhook.update({
      where: { id },
      data: {
        ...(dto.provider !== undefined && { provider: dto.provider }),
        ...(dto.webhookUrl !== undefined && { webhookUrl: dto.webhookUrl }),
        ...(dto.secret !== undefined && { secret: dto.secret }),
        ...(dto.events !== undefined && { events: dto.events }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
      },
    });
  }

  async deleteIntegrationWebhook(companyId: string, id: string) {
    const webhook = await this.prisma.integrationWebhook.findFirst({
      where: { id, companyId },
    });
    if (!webhook) {
      throw new NotFoundException('Webhook not found');
    }
    await this.prisma.integrationWebhook.delete({ where: { id } });
  }

  async getIntegrationWebhookDeliveries(
    companyId: string,
    webhookId: string,
    limit = 50,
  ) {
    const webhook = await this.prisma.integrationWebhook.findFirst({
      where: { id: webhookId, companyId },
    });
    if (!webhook) {
      throw new NotFoundException('Webhook not found');
    }
    return this.prisma.integrationWebhookDelivery.findMany({
      where: { webhookId },
      orderBy: { createdAt: 'desc' },
      take: Math.min(limit, 500),
    });
  }

  // ==================== Welcome Email ====================

  /** Данните за welcome имейла БЕЗ да пипа паролата (за преглед). */
  async welcomeEmailVars(companyId: string, userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });
    if (!company) throw new NotFoundException('Company not found');
    const userCompany = await this.prisma.userCompany.findUnique({
      where: { userId_companyId: { userId, companyId } },
      include: { role: true },
    });
    return {
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      companyName: company.name,
      roleName: userCompany?.role?.name || 'Потребител',
      password: '',
    };
  }

  async prepareWelcomeEmail(
    companyId: string,
    userId: string,
    providedPassword?: string,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    if (!user.loginEnabled) {
      throw new BadRequestException(
        'Потребителят е без достъп до системата. Първо включете достъпа.',
      );
    }

    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });
    if (!company) {
      throw new NotFoundException('Company not found');
    }

    // Get the user's role in this company
    const userCompany = await this.prisma.userCompany.findUnique({
      where: {
        userId_companyId: {
          userId,
          companyId,
        },
      },
      include: {
        role: true,
      },
    });

    const roleName = userCompany?.role?.name || 'Потребител';

    // Generate or use provided password
    const password =
      providedPassword || crypto.randomBytes(9).toString('base64').slice(0, 12);
    const wasGenerated = !providedPassword;

    // Hash and update the user's password
    const hashedPassword = await bcrypt.hash(password, 10);
    await this.prisma.user.update({
      where: { id: userId },
      data: { password: hashedPassword },
    });

    return {
      user,
      company,
      roleName,
      password,
      wasGenerated,
    };
  }

  // ==================== WooCommerce Import ====================

  async importWooCommerceProducts(
    companyId: string,
    fileBuffer: Buffer,
    userId: string,
  ) {
    // Verify company exists
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { id: true, vatNumber: true, currencyId: true },
    });
    if (!company) {
      throw new NotFoundException('Компанията не е намерена');
    }

    // Parse CSV
    let records: Record<string, string>[];
    try {
      records = parse(fileBuffer, {
        columns: true,
        skip_empty_lines: true,
        bom: true,
        relax_column_count: true,
      });
    } catch {
      throw new BadRequestException('Невалиден CSV файл');
    }

    if (records.length === 0) {
      throw new BadRequestException('CSV файлът е празен');
    }

    // Get existing SKUs for this company
    const existingProducts = await this.prisma.product.findMany({
      where: { companyId },
      select: { sku: true },
    });
    const existingSkus = new Set(existingProducts.map((p) => p.sku));

    // Get existing categories for this company (with parentId for hierarchy)
    const existingCategories = await this.prisma.productCategory.findMany({
      where: { companyId },
      select: { id: true, name: true, parentId: true },
    });
    // Map: "parentId|lowercaseName" → id (for hierarchy lookup)
    const categoryMap = new Map<string, string>();
    for (const c of existingCategories) {
      categoryMap.set(`${c.parentId || ''}|${c.name.toLowerCase()}`, c.id);
    }

    // Default VAT rate
    const defaultVatRate = company.vatNumber ? 20 : 0;

    // Process in chunks
    const CHUNK_SIZE = 50;
    let created = 0;
    let skipped = 0;
    const errors: string[] = [];

    for (let i = 0; i < records.length; i += CHUNK_SIZE) {
      const chunk = records.slice(i, i + CHUNK_SIZE);
      const productsToCreate: Prisma.ProductCreateManyInput[] = [];

      for (const row of chunk) {
        // WooCommerce CSV columns mapping
        const sku = (row['SKU'] || '').trim();
        const name = (row['Name'] || '').trim();
        const regularPrice = row['Regular price'] || row['Sale price'] || '';
        const description = (
          row['Description'] ||
          row['Short description'] ||
          ''
        ).trim();
        const weight = row['Weight (kg)'] || row['Weight (lbs)'] || '';
        const length = row['Length (cm)'] || row['Length (in)'] || '';
        const width = row['Width (cm)'] || row['Width (in)'] || '';
        const height = row['Height (cm)'] || row['Height (in)'] || '';
        const stock = row['Stock'] || '';
        const lowStock = row['Low stock amount'] || '';
        const manageStock = row['Manage stock?'] || '';
        const published = row['Published'] || '';
        const categories = (row['Categories'] || '').trim();
        const type = (row['Type'] || '').trim().toLowerCase();

        // Skip variable product parent rows and variations without SKU
        if (!name && !sku) {
          skipped++;
          continue;
        }

        // Generate SKU if missing
        const finalSku =
          sku || `WC-${i + chunk.indexOf(row) + 1}-${Date.now()}`;

        if (existingSkus.has(finalSku)) {
          skipped++;
          continue;
        }

        // Parse price
        const salePrice = parseFloat(regularPrice) || 0;

        if (!name) {
          errors.push(
            `Ред ${i + chunk.indexOf(row) + 2}: Липсва име на продукт`,
          );
          continue;
        }

        // Resolve category hierarchy from WooCommerce "Parent > Child > Grandchild, OtherCat" format
        let categoryId: string | null = null;
        if (categories) {
          // Take the first category path (before comma)
          const firstCategoryPath = categories.split(',')[0].trim();
          const parts = firstCategoryPath
            .split('>')
            .map((p) => p.trim())
            .filter(Boolean);

          let parentId: string | null = null;
          for (const catName of parts) {
            const key = `${parentId || ''}|${catName.toLowerCase()}`;
            if (categoryMap.has(key)) {
              parentId = categoryMap.get(key)!;
            } else {
              // Create the category with parent
              const newCat = await this.prisma.productCategory.create({
                data: {
                  name: catName,
                  companyId,
                  parentId,
                },
              });
              categoryMap.set(key, newCat.id);
              parentId = newCat.id;
            }
          }
          categoryId = parentId;
        }

        // Skip WooCommerce "variable" parent rows (they have no price usually)
        if (type === 'variable') {
          skipped++;
          continue;
        }

        productsToCreate.push({
          sku: finalSku,
          name,
          description: description || null,
          salePrice: salePrice,
          purchasePrice: null,
          vatRate: defaultVatRate,
          weight: parseFloat(weight) || null,
          dimensionsL: parseFloat(length) || null,
          dimensionsW: parseFloat(width) || null,
          dimensionsH: parseFloat(height) || null,
          minStock: parseFloat(lowStock) || null,
          trackInventory:
            manageStock === '1' || manageStock.toLowerCase() === 'yes',
          isActive: published !== '0' && published.toLowerCase() !== 'no',
          type: 'PRODUCT',
          unit: 'PIECE',
          companyId,
          createdById: userId,
          categoryId,
          purchaseCurrencyId: company.currencyId,
          saleCurrencyId: company.currencyId,
        });

        existingSkus.add(finalSku);
      }

      if (productsToCreate.length > 0) {
        const result = await this.prisma.product.createMany({
          data: productsToCreate,
          skipDuplicates: true,
        });
        created += result.count;
      }
    }

    return {
      total: records.length,
      created,
      skipped,
      errors: errors.slice(0, 20), // Limit error messages
    };
  }
}
