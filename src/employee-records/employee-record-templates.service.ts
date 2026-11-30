import { Injectable, NotFoundException } from '@nestjs/common';
import { EmployeeRecordTemplateKind } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateEmployeeRecordTemplateDto,
  UpdateEmployeeRecordTemplateDto,
} from './dto';

/**
 * The texts a company issues its dossier documents from. The merge fields
 * are filled in and the PDF is made in the browser; here they are only kept.
 */
@Injectable()
export class EmployeeRecordTemplatesService {
  constructor(private prisma: PrismaService) {}

  findAll(
    companyId: string,
    filter: { kind?: EmployeeRecordTemplateKind; activeOnly?: boolean } = {},
  ) {
    return this.prisma.employeeRecordTemplate.findMany({
      where: {
        companyId,
        ...(filter.kind ? { kind: filter.kind } : {}),
        ...(filter.activeOnly ? { isActive: true } : {}),
      },
      orderBy: [{ kind: 'asc' }, { name: 'asc' }],
    });
  }

  async findOne(companyId: string, id: string) {
    const template = await this.prisma.employeeRecordTemplate.findFirst({
      where: { id, companyId },
    });
    if (!template) throw new NotFoundException('Шаблонът не е намерен');
    return template;
  }

  create(companyId: string, dto: CreateEmployeeRecordTemplateDto) {
    return this.prisma.employeeRecordTemplate.create({
      data: {
        companyId,
        kind: dto.kind,
        name: dto.name.trim(),
        content: dto.content,
        isActive: dto.isActive ?? true,
      },
    });
  }

  async update(
    companyId: string,
    id: string,
    dto: UpdateEmployeeRecordTemplateDto,
  ) {
    await this.findOne(companyId, id);
    return this.prisma.employeeRecordTemplate.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.content !== undefined ? { content: dto.content } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
  }

  async remove(companyId: string, id: string) {
    await this.findOne(companyId, id);
    await this.prisma.employeeRecordTemplate.delete({ where: { id } });
    return { message: 'Шаблонът е изтрит успешно' };
  }
}
