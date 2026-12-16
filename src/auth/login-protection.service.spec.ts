import { HttpException, UnauthorizedException } from '@nestjs/common';
import { BotProtectionService } from '../bot-protection/bot-protection.service';
import {
  BURST,
  BURST_CAPTCHA_MS,
  CAPTCHA_AFTER,
  LOCK_AFTER,
  LOCK_MS,
  LOGIN_CAPTCHA_CODE,
  LoginProtectionService,
} from './login-protection.service';

const EMAIL = 'person@example.test';

function build(siteKey: string | null = null) {
  const bot = {
    getSiteKey: () => siteKey,
    assertCaptcha: jest.fn().mockResolvedValue(undefined),
  };
  const service = new LoginProtectionService(
    bot as unknown as BotProtectionService,
  );
  const wrong = (token?: string, email = EMAIL) =>
    service
      .guard(email, token, undefined, () =>
        Promise.reject(new UnauthorizedException('Invalid credentials')),
      )
      .then(
        () => {
          throw new Error('expected a refusal');
        },
        (error: HttpException) => error,
      );
  const right = (token?: string) =>
    service.guard(EMAIL, token, undefined, () => Promise.resolve('in'));
  return { service, bot, wrong, right };
}

describe('LoginProtectionService', () => {
  afterEach(() => jest.useRealTimers());

  it('locks after ten wrong passwords, even for the right one', async () => {
    const { wrong, right } = build();
    for (let i = 1; i < LOCK_AFTER; i++) {
      expect((await wrong()).getStatus()).toBe(401);
    }
    expect((await wrong()).getStatus()).toBe(429);
    await expect(right()).rejects.toThrow('Твърде много грешни пароли');
  });

  it('opens again after fifteen minutes; attempts while locked do not extend it', async () => {
    jest.useFakeTimers();
    const { wrong, right } = build();
    for (let i = 0; i < LOCK_AFTER; i++) await wrong();
    jest.advanceTimersByTime(LOCK_MS - 1000);
    expect((await wrong()).getStatus()).toBe(429);
    jest.advanceTimersByTime(1000);
    await expect(right()).resolves.toBe('in');
  });

  it('starts over after a right password', async () => {
    const { wrong, right } = build();
    for (let i = 1; i < LOCK_AFTER; i++) await wrong();
    await expect(right()).resolves.toBe('in');
    expect((await wrong()).getStatus()).toBe(401);
  });

  it('counts each address separately and ignores letter case', async () => {
    const { wrong } = build();
    for (let i = 0; i < LOCK_AFTER; i++) {
      await wrong(undefined, EMAIL.toUpperCase());
    }
    expect((await wrong()).getStatus()).toBe(429);
    expect((await wrong(undefined, 'other@example.test')).getStatus()).toBe(
      401,
    );
  });

  it('does not let parallel requests past the limit', async () => {
    const { service } = build();
    const check = jest.fn(async () => {
      await new Promise((resolve) => setImmediate(resolve));
      throw new UnauthorizedException();
    });
    await Promise.allSettled(
      Array.from({ length: 30 }, () =>
        service.guard(EMAIL, undefined, undefined, check),
      ),
    );
    expect(check).toHaveBeenCalledTimes(LOCK_AFTER);
  });

  it('does not count a failure that is not a wrong password', async () => {
    const { service, right } = build();
    for (let i = 0; i < LOCK_AFTER + 5; i++) {
      await expect(
        service.guard(EMAIL, undefined, undefined, () =>
          Promise.reject(new Error('database is down')),
        ),
      ).rejects.toThrow('database is down');
    }
    await expect(right()).resolves.toBe('in');
  });

  it('asks for the robot check after three wrong passwords', async () => {
    const { wrong, right, bot } = build('site');
    for (let i = 1; i < CAPTCHA_AFTER; i++) {
      expect((await wrong()).getResponse()).not.toHaveProperty('code');
    }
    expect((await wrong()).getResponse()).toMatchObject({
      message: 'Invalid credentials',
      code: LOGIN_CAPTCHA_CODE,
      details: { siteKey: 'site' },
    });
    await expect(right()).rejects.toThrow('Потвърдете, че не сте робот.');
    expect(bot.assertCaptcha).not.toHaveBeenCalled();
    await expect(right('token')).resolves.toBe('in');
    expect(bot.assertCaptcha).toHaveBeenCalledTimes(1);
  });

  it('never asks for the robot check when it is not configured', async () => {
    const { wrong, right } = build(null);
    for (let i = 0; i < CAPTCHA_AFTER + 1; i++) {
      expect((await wrong()).getResponse()).not.toHaveProperty('code');
    }
    await expect(right()).resolves.toBe('in');
  });

  describe('ten wrong passwords in a second from one network', () => {
    const OFFICE = '198.51.100.7';
    const attempt = (
      service: LoginProtectionService,
      email: string,
      isRight: boolean,
      { ip = OFFICE, token }: { ip?: string; token?: string } = {},
    ) =>
      service
        .guard(email, token, ip, () =>
          isRight
            ? Promise.resolve('in')
            : Promise.reject(new UnauthorizedException()),
        )
        .then(
          () => 200,
          (error: HttpException) => error.getStatus(),
        );
    const burst = async (service: LoginProtectionService) => {
      for (let i = 0; i < BURST; i++) {
        expect(await attempt(service, `p${i}@example.test`, false)).toBe(401);
      }
    };

    it('bring up the robot check for that network; a colleague passes it', async () => {
      jest.useFakeTimers();
      const { service } = build('site');
      await burst(service);
      const colleague = 'colleague@example.test';
      expect(await attempt(service, colleague, true)).toBe(400);
      expect(await attempt(service, colleague, true, { token: 'ok' })).toBe(
        200,
      );
      expect(
        await attempt(service, 'other@example.test', true, {
          ip: '203.0.113.9',
        }),
      ).toBe(200);
      jest.advanceTimersByTime(BURST_CAPTCHA_MS);
      expect(await attempt(service, colleague, true)).toBe(200);
    });

    it('never refuse the network when the robot check is not configured', async () => {
      const { service } = build(null);
      await burst(service);
      expect(await attempt(service, 'colleague@example.test', true)).toBe(200);
    });

    it('are not reached by a whole office signing in at once', async () => {
      const { service } = build('site');
      const answers = await Promise.all(
        Array.from({ length: 200 }, (_, i) =>
          attempt(service, `p${i}@example.test`, true),
        ),
      );
      expect(new Set(answers)).toEqual(new Set([200]));
      expect(await attempt(service, 'late@example.test', true)).toBe(200);
    });
  });

  it('locks only the code step of one person after ten wrong codes', async () => {
    const { service, right } = build();
    const code = (userId: string) =>
      service
        .guardCode(userId, () => Promise.reject(new UnauthorizedException()))
        .catch((error: HttpException) => error.getStatus());
    for (let i = 0; i < LOCK_AFTER; i++) expect(await code('u1')).toBe(401);
    expect(await code('u1')).toBe(429);
    expect(await code('u2')).toBe(401);
    await expect(right()).resolves.toBe('in');
  });
});
