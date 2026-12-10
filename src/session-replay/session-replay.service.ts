import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  decryptSecret,
  encryptSecret,
} from '../common/utils/secret-crypto.util';
import { assertSafePublicUrl } from '../common/utils/safe-url';
import { SaveSessionReplayConfigDto } from './dto/save-config.dto';

/** What is needed to pass a recording on to the recording service. */
export interface ResolvedReplayConfig {
  baseUrl: string;
  siteKey: string;
  secret: string;
}

// The recorder sends a chunk every few seconds per visitor. The settings are
// kept for a short while instead of being read on each of those requests.
const CONFIG_TTL_MS = 30_000;
const RECORDER_TTL_MS = 5 * 60_000;
/** The recording service may be down. The site must not wait for it. */
export const REPLAY_TIMEOUT_MS = 5000;

@Injectable()
export class SessionReplayService {
  private readonly logger = new Logger(SessionReplayService.name);
  private resolved: { at: number; value: ResolvedReplayConfig | null } | null =
    null;
  private recorder: { at: number; baseUrl: string; body: Buffer } | null = null;

  constructor(private prisma: PrismaService) {}

  /** For the admin page. The secret itself is never returned. */
  async getConfig() {
    const config = await this.prisma.sessionReplayConfig.findFirst({
      orderBy: { createdAt: 'desc' },
    });
    if (!config) return null;
    return {
      id: config.id,
      isActive: config.isActive,
      baseUrl: config.baseUrl,
      siteKey: config.siteKey,
      hasSecret: !!config.secretEncrypted,
      updatedAt: config.updatedAt,
    };
  }

  async saveConfig(dto: SaveSessionReplayConfigDto) {
    const baseUrl = dto.baseUrl.trim().replace(/\/+$/, '');
    // Recordings are sent there with the secret attached, from this server.
    await assertSafePublicUrl(baseUrl);

    const existing = await this.prisma.sessionReplayConfig.findFirst({
      orderBy: { createdAt: 'desc' },
    });
    const secret = dto.secret?.trim();
    const secretEncrypted = secret
      ? encryptSecret(secret)
      : (existing?.secretEncrypted ?? null);
    if (dto.isActive && !secretEncrypted) {
      throw new BadRequestException(
        'Въведете тайния ключ, за да включите записването',
      );
    }

    const data = {
      isActive: dto.isActive,
      baseUrl,
      siteKey: dto.siteKey,
      secretEncrypted,
    };
    if (existing) {
      await this.prisma.sessionReplayConfig.update({
        where: { id: existing.id },
        data,
      });
    } else {
      await this.prisma.sessionReplayConfig.create({ data });
    }
    this.resolved = null;
    this.recorder = null;
    return this.getConfig();
  }

  /** The working settings, or null when recording is off or incomplete. */
  async resolve(): Promise<ResolvedReplayConfig | null> {
    if (this.resolved && Date.now() - this.resolved.at < CONFIG_TTL_MS) {
      return this.resolved.value;
    }
    const value = await this.load();
    this.resolved = { at: Date.now(), value };
    return value;
  }

  private async load(): Promise<ResolvedReplayConfig | null> {
    const config = await this.prisma.sessionReplayConfig.findFirst({
      orderBy: { createdAt: 'desc' },
    });
    if (!config?.isActive || !config.secretEncrypted) return null;
    try {
      return {
        baseUrl: config.baseUrl,
        siteKey: config.siteKey,
        secret: decryptSecret(config.secretEncrypted),
      };
    } catch (err) {
      this.logger.error('Failed to decrypt the session replay secret', err);
      return null;
    }
  }

  /** The recorder script, fetched from the recording service. */
  async recorderScript(): Promise<Buffer | null> {
    const config = await this.resolve();
    if (!config) return null;
    const cached = this.recorder;
    if (
      cached &&
      cached.baseUrl === config.baseUrl &&
      Date.now() - cached.at < RECORDER_TTL_MS
    ) {
      return cached.body;
    }
    try {
      const answer = await fetch(`${config.baseUrl}/recorder.js`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(REPLAY_TIMEOUT_MS),
      });
      if (!answer.ok) return null;
      const body = Buffer.from(await answer.arrayBuffer());
      this.recorder = { at: Date.now(), baseUrl: config.baseUrl, body };
      return body;
    } catch {
      return null;
    }
  }

  /**
   * Passes one chunk of a recording on, with the secret that tells the
   * recording service it comes from this site. Returns the status to give
   * the recorder (403 and 413 make it stop).
   */
  async forward(chunk: {
    body: Buffer;
    search: string;
    visitorIp: string;
    headers: Record<string, string | undefined>;
  }): Promise<number> {
    const config = await this.resolve();
    if (!config) return 404;

    const headers: Record<string, string> = {
      'X-Replay-Secret': config.secret,
      // The service counts its limits per visitor, not per sending server.
      'X-Replay-Client-IP': chunk.visitorIp,
    };
    for (const [name, value] of Object.entries(chunk.headers)) {
      if (value) headers[name] = value;
    }
    try {
      const answer = await fetch(`${config.baseUrl}/ingest${chunk.search}`, {
        method: 'POST',
        headers,
        body: new Uint8Array(chunk.body),
        redirect: 'manual',
        signal: AbortSignal.timeout(REPLAY_TIMEOUT_MS),
      });
      return answer.status;
    } catch {
      // The recording service is unreachable: the recording is simply lost.
      return 502;
    }
  }
}
