import { BadRequestException, HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BotProtectionService } from './bot-protection.service';
import { PrismaService } from '../prisma/prisma.service';

function build(env: Record<string, string>, counts = { fromIp: 0, total: 0 }) {
  const config = { get: (key: string) => env[key] } as unknown as ConfigService;
  const prisma = {
    termsAcceptance: { count: jest.fn().mockResolvedValue(counts.fromIp) },
    company: { count: jest.fn().mockResolvedValue(counts.total) },
  };
  return {
    service: new BotProtectionService(
      config,
      prisma as unknown as PrismaService,
    ),
    prisma,
  };
}

const KEYS = { TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret' };

describe('BotProtectionService', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
    jest.useRealTimers();
  });

  it('refuses a filled hidden field and lets an empty one through', () => {
    const { service } = build({});
    expect(() => service.assertHuman('http://spam.example')).toThrow(
      BadRequestException,
    );
    expect(() => service.assertHuman('')).not.toThrow();
    expect(() => service.assertHuman(undefined)).not.toThrow();
  });

  it('keeps the robot check off until both keys are set', async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock;
    const { service } = build({ TURNSTILE_SITE_KEY: 'site' });
    expect(service.getSiteKey()).toBeNull();
    await expect(service.assertCaptcha(undefined)).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires a token when the robot check is on', async () => {
    const { service } = build(KEYS);
    expect(service.getSiteKey()).toBe('site');
    await expect(service.assertCaptcha(undefined)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('passes a token Cloudflare accepts and refuses one it rejects', async () => {
    const { service } = build(KEYS);
    global.fetch = jest
      .fn()
      .mockResolvedValue({ json: () => Promise.resolve({ success: true }) });
    await expect(
      service.assertCaptcha('good', '1.2.3.4'),
    ).resolves.toBeUndefined();
    const calls = (global.fetch as jest.Mock).mock.calls as [
      string,
      { body: URLSearchParams },
    ][];
    const body = calls[0][1].body;
    expect(body.get('secret')).toBe('secret');
    expect(body.get('response')).toBe('good');
    expect(body.get('remoteip')).toBe('1.2.3.4');

    global.fetch = jest
      .fn()
      .mockResolvedValue({ json: () => Promise.resolve({ success: false }) });
    await expect(service.assertCaptcha('bad')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('refuses when Cloudflare cannot be reached', async () => {
    const { service } = build(KEYS);
    global.fetch = jest.fn().mockRejectedValue(new Error('network down'));
    await expect(service.assertCaptcha('any')).rejects.toMatchObject({
      status: 503,
    });
  });

  it('caps verification emails per address, and forgets after an hour', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-15T10:00:00Z'));
    const { service } = build({});
    service.countVerificationEmail('A@example.test');
    service.countVerificationEmail('a@example.test');
    service.countVerificationEmail('a@example.test');
    expect(() => service.countVerificationEmail('a@EXAMPLE.test')).toThrow(
      HttpException,
    );
    // Another address is not affected
    expect(() =>
      service.countVerificationEmail('b@example.test'),
    ).not.toThrow();
    jest.setSystemTime(new Date('2026-12-15T11:00:01Z'));
    expect(() =>
      service.countVerificationEmail('a@example.test'),
    ).not.toThrow();
  });

  it('caps verification emails for everyone together', () => {
    const { service } = build({});
    for (let i = 0; i < 60; i++) {
      service.countVerificationEmail(`person${i}@example.test`);
    }
    expect(() =>
      service.countVerificationEmail('one-more@example.test'),
    ).toThrow(HttpException);
  });

  it('caps registrations per network address and per day', async () => {
    await expect(
      build({}, { fromIp: 2, total: 10 }).service.assertRegistrationAllowed(
        '1.2.3.4',
      ),
    ).resolves.toBeUndefined();
    await expect(
      build({}, { fromIp: 3, total: 10 }).service.assertRegistrationAllowed(
        '1.2.3.4',
      ),
    ).rejects.toMatchObject({ status: 429 });
    await expect(
      build({}, { fromIp: 0, total: 40 }).service.assertRegistrationAllowed(
        '1.2.3.4',
      ),
    ).rejects.toMatchObject({ status: 429 });
    // The daily cap can be raised from the settings
    await expect(
      build(
        { SIGNUP_DAILY_LIMIT: '100' },
        { fromIp: 0, total: 40 },
      ).service.assertRegistrationAllowed('1.2.3.4'),
    ).resolves.toBeUndefined();
  });
});
