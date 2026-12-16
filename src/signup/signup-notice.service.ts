import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';

/**
 * The one person told about a new registration. Fixed on purpose: neither a
 * setting, a role nor anything in a request can add or change a recipient.
 */
export const REGISTRATION_NOTICE_EMAIL = 'svetlozarrosenov@gmail.com';

export interface RegistrationNotice {
  companyName: string;
  eik: string;
  industry: string;
  personName: string;
  email: string;
  phone: string;
  /** The plan in the main tenant; null when it could not be created. */
  planId: string | null;
}

const escapeHtml = (text: string) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Tells the platform owner, by email and on the phone, that a company registered. */
@Injectable()
export class SignupNoticeService {
  private readonly logger = new Logger(SignupNoticeService.name);

  constructor(
    private config: ConfigService,
    private prisma: PrismaService,
    private mail: MailService,
    private push: PushNotificationsService,
  ) {}

  /** Never throws: a failed notice must not spoil a registration. */
  async companyRegistered(notice: RegistrationNotice): Promise<void> {
    // Local test registrations must not reach a real inbox or phone
    if (this.config.get<string>('NODE_ENV') !== 'production') {
      this.logger.log(
        `Not in production: no notice sent for new company ${notice.companyName}`,
      );
      return;
    }
    const path = notice.planId
      ? `/dashboard/admin/cortana-plans/${notice.planId}`
      : '/dashboard/admin/cortana-plans';
    const results = await Promise.allSettled([
      this.sendEmail(notice, path),
      this.sendPush(notice, path),
    ]);
    for (const result of results) {
      if (result.status === 'rejected') {
        this.logger.error(
          `Registration notice failed: ${(result.reason as Error).message}`,
        );
      }
    }
  }

  private async sendEmail(notice: RegistrationNotice, path: string) {
    const site = (
      this.config.get<string>('FRONTEND_URL') || 'https://cortanasoft.com'
    ).replace(/\/+$/, '');
    const rows = [
      ['Фирма', notice.companyName],
      ['ЕИК', notice.eik],
      ['Бранш', notice.industry],
      ['Име', notice.personName],
      ['Телефон', notice.phone],
      ['Имейл', notice.email],
    ]
      .map(
        ([label, value]) =>
          `<tr><td style="padding:6px 16px 6px 0;color:#71717a;">${label}</td><td style="padding:6px 0;color:#18181b;font-weight:600;">${escapeHtml(value)}</td></tr>`,
      )
      .join('');
    await this.mail.send({
      to: REGISTRATION_NOTICE_EMAIL,
      subject: `Нова регистрация: ${notice.companyName.replace(/\s+/g, ' ')}`,
      html: `<!DOCTYPE html>
<html lang="bg">
<head><meta charset="UTF-8"></head>
<body style="margin:0;padding:24px;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;">
  <p style="margin:0 0 16px;color:#18181b;">Нова фирма се регистрира в CortanaSoft.</p>
  <table cellpadding="0" cellspacing="0">${rows}</table>
  <p style="margin:20px 0 0;"><a href="${site}${path}" style="color:#4f46e5;">Отвори в Кортана планове</a></p>
</body>
</html>`,
    });
  }

  private async sendPush(notice: RegistrationNotice, path: string) {
    // Only as a member of the platform's own company
    const owner = await this.prisma.user.findFirst({
      where: {
        email: { equals: REGISTRATION_NOTICE_EMAIL, mode: 'insensitive' },
        isActive: true,
        loginEnabled: true,
        userCompanies: { some: { company: { role: 'OWNER' } } },
      },
      select: { id: true },
    });
    if (!owner) return;
    await this.push.sendToUser(owner.id, {
      title: 'Нова регистрация',
      body: `${notice.companyName}, ${notice.personName}, ${notice.phone}`,
      url: path,
      tag: `registration-${notice.eik}`,
    });
  }
}
