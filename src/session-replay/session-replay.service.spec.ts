import { SessionReplayService } from './session-replay.service';
import { encryptSecret } from '../common/utils/secret-crypto.util';

jest.mock('../common/utils/safe-url', () => ({
  assertSafePublicUrl: jest.fn().mockResolvedValue(undefined),
}));

type Row = {
  id: string;
  isActive: boolean;
  baseUrl: string;
  siteKey: string;
  secretEncrypted: string | null;
  createdAt: Date;
  updatedAt: Date;
};

function makeService(initial: Row | null = null) {
  let row = initial;
  const prisma = {
    sessionReplayConfig: {
      findFirst: jest.fn(() => Promise.resolve(row)),
      create: jest.fn(({ data }: { data: Partial<Row> }) => {
        row = {
          id: 'c1',
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        } as Row;
        return Promise.resolve(row);
      }),
      update: jest.fn(({ data }: { data: Partial<Row> }) => {
        row = { ...(row as Row), ...data };
        return Promise.resolve(row);
      }),
    },
  };
  return { service: new SessionReplayService(prisma as never), prisma };
}

const SITE_KEY = 'sr_0123456789abcdef0123456789abcdef';

describe('SessionReplayService', () => {
  const originalFetch = global.fetch;
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || 'a'.repeat(64);
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('does not switch recording on without a secret', async () => {
    const { service } = makeService();
    await expect(
      service.saveConfig({
        isActive: true,
        baseUrl: 'https://replay.example.com',
        siteKey: SITE_KEY,
      }),
    ).rejects.toThrow();
  });

  it('never returns the secret and keeps it when saved again without one', async () => {
    const { service } = makeService();
    const saved = await service.saveConfig({
      isActive: true,
      baseUrl: 'https://replay.example.com/',
      siteKey: SITE_KEY,
      secret: 'top-secret',
    });
    expect(saved).toMatchObject({
      baseUrl: 'https://replay.example.com',
      hasSecret: true,
    });
    expect(JSON.stringify(saved)).not.toContain('top-secret');

    await service.saveConfig({
      isActive: true,
      baseUrl: 'https://replay.example.com',
      siteKey: SITE_KEY,
    });
    expect((await service.resolve())?.secret).toBe('top-secret');
  });

  it('resolves to nothing while switched off', async () => {
    const { service } = makeService({
      id: 'c1',
      isActive: false,
      baseUrl: 'https://replay.example.com',
      siteKey: SITE_KEY,
      secretEncrypted: encryptSecret('s'),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    expect(await service.resolve()).toBeNull();
    expect(
      await service.forward({
        body: Buffer.from('x'),
        search: '',
        visitorIp: '203.0.113.5',
        headers: {},
      }),
    ).toBe(404);
  });

  it('passes a chunk on with the secret and the visitor address', async () => {
    const { service } = makeService({
      id: 'c1',
      isActive: true,
      baseUrl: 'https://replay.example.com',
      siteKey: SITE_KEY,
      secretEncrypted: encryptSecret('top-secret'),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const fetchMock = jest.fn().mockResolvedValue({ status: 204 });
    global.fetch = fetchMock as never;

    const status = await service.forward({
      body: Buffer.from('chunk'),
      search: '?z=1',
      visitorIp: '203.0.113.5',
      headers: { origin: 'https://example.com', referer: undefined },
    });

    expect(status).toBe(204);
    const [url, init] = fetchMock.mock.calls[0] as [
      string,
      { headers: Record<string, string> },
    ];
    expect(url).toBe('https://replay.example.com/ingest?z=1');
    expect(init.headers).toEqual({
      'X-Replay-Secret': 'top-secret',
      'X-Replay-Client-IP': '203.0.113.5',
      origin: 'https://example.com',
    });
  });

  it('answers 502 when the recording service is unreachable', async () => {
    const { service } = makeService({
      id: 'c1',
      isActive: true,
      baseUrl: 'https://replay.example.com',
      siteKey: SITE_KEY,
      secretEncrypted: encryptSecret('s'),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    global.fetch = jest.fn().mockRejectedValue(new Error('down')) as never;
    expect(
      await service.forward({
        body: Buffer.from('x'),
        search: '',
        visitorIp: '',
        headers: {},
      }),
    ).toBe(502);
  });
});
