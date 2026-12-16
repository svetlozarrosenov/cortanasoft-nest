import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';
import {
  RegistrationNotice,
  SignupNoticeService,
} from './signup-notice.service';

const OWNER = 'svetlozarrosenov@gmail.com';
const notice: RegistrationNotice = {
  companyName: 'Тест <b>ЕООД</b>',
  eik: '900000001',
  industry: 'Друго',
  personName: 'Иван Тестов',
  email: 'client@example.test',
  phone: '0888 123 456',
  planId: 'plan-1',
};

function build(nodeEnv: string, owner: { id: string } | null = { id: 'me' }) {
  const env: Record<string, string> = {
    NODE_ENV: nodeEnv,
    FRONTEND_URL: 'https://site.example/',
  };
  const findFirst = jest.fn().mockResolvedValue(owner);
  const send = jest.fn().mockResolvedValue(undefined);
  const sendToUser = jest.fn().mockResolvedValue({ success: 1, failed: 0 });
  const service = new SignupNoticeService(
    { get: (key: string) => env[key] } as unknown as ConfigService,
    { user: { findFirst } } as unknown as PrismaService,
    { send } as unknown as MailService,
    { sendToUser } as unknown as PushNotificationsService,
  );
  return { service, findFirst, send, sendToUser };
}

describe('SignupNoticeService', () => {
  it('tells only the owner: one email address, one user', async () => {
    const { service, findFirst, send, sendToUser } = build('production');
    await service.companyRegistered(notice);

    expect(send).toHaveBeenCalledTimes(1);
    const mail = (send.mock.calls as [{ to: string; html: string }][])[0][0];
    expect(mail.to).toBe(OWNER);
    expect(mail.html).toContain('0888 123 456');
    expect(mail.html).toContain(
      'https://site.example/dashboard/admin/cortana-plans/plan-1',
    );
    expect(mail.html).not.toContain('<b>ЕООД</b>');

    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          email: { equals: OWNER, mode: 'insensitive' },
          isActive: true,
          loginEnabled: true,
          userCompanies: { some: { company: { role: 'OWNER' } } },
        },
      }),
    );
    expect(sendToUser).toHaveBeenCalledTimes(1);
    expect(sendToUser).toHaveBeenCalledWith('me', expect.anything());
  });

  it('sends no phone notice when the owner is not in the main tenant', async () => {
    const { service, sendToUser } = build('production', null);
    await service.companyRegistered(notice);
    expect(sendToUser).not.toHaveBeenCalled();
  });

  it('sends nothing outside production', async () => {
    const { service, send, sendToUser } = build('development');
    await service.companyRegistered(notice);
    expect(send).not.toHaveBeenCalled();
    expect(sendToUser).not.toHaveBeenCalled();
  });

  it('one channel failing stops neither the other nor the registration', async () => {
    const { service, send, sendToUser } = build('production');
    send.mockRejectedValue(new Error('mail is down'));
    await expect(service.companyRegistered(notice)).resolves.toBeUndefined();
    expect(sendToUser).toHaveBeenCalledTimes(1);
  });
});
