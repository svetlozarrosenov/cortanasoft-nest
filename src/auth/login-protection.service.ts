import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { BotProtectionService } from '../bot-protection/bot-protection.service';

const MINUTE_MS = 60 * 1000;
/** Wrong passwords in a row after which the "not a robot" check appears. */
export const CAPTCHA_AFTER = 3;
/** Wrong passwords in a row after which the account is locked. */
export const LOCK_AFTER = 10;
export const LOCK_MS = 15 * MINUTE_MS;
/** A shorter run of wrong passwords is forgotten after this long. */
const FORGET_MS = 60 * MINUTE_MS;

/** Wrong passwords from one network within a second: no people do that. */
export const BURST = 10;
const BURST_MS = 1000;
/** How long that network is asked for the robot check afterwards. */
export const BURST_CAPTCHA_MS = 10 * MINUTE_MS;

/** Tells the login page to show the "not a robot" check. */
export const LOGIN_CAPTCHA_CODE = 'LOGIN_CAPTCHA';

interface Attempts {
  count: number;
  lastAt: number;
}

interface Burst {
  /** Times of the wrong passwords within the last second. */
  times: number[];
  captchaUntil: number;
}

/**
 * Guards sign-in without ever refusing a network: an office shares one
 * address, and someone else's mistakes must not keep people out.
 *  - ten wrong passwords in a row lock that one account for 15 minutes;
 *  - three in a row, or ten in a second from one network, bring up the
 *    "not a robot" check. People pass it; scripts do not.
 *
 * Attempts are counted per typed address whether or not it has an account, so
 * the answers never reveal which addresses are registered. Kept in memory: a
 * restart clears the counters. Sign-in with Google is not affected, and a
 * password reset lifts the lock.
 */
@Injectable()
export class LoginProtectionService {
  private readonly logger = new Logger(LoginProtectionService.name);
  private readonly attempts = new Map<string, Attempts>();
  private readonly bursts = new Map<string, Burst>();

  constructor(private botProtection: BotProtectionService) {}

  /**
   * Runs a password check under the protection: refuses when the account is
   * locked or the robot check is due, counts a wrong password, and forgets
   * the count after a right one.
   */
  async guard<T>(
    email: string,
    captchaToken: string | undefined,
    ip: string | undefined,
    checkPassword: () => Promise<T>,
  ): Promise<T> {
    const key = email.trim().toLowerCase();
    this.assertNotLocked(key);
    if (this.captchaDue(key, ip)) {
      if (!captchaToken) {
        throw new BadRequestException({
          message: 'Потвърдете, че не сте робот.',
          ...this.captchaHint(),
        });
      }
      await this.botProtection.assertCaptcha(captchaToken, ip);
      // Other requests may have used up the attempts in the meantime
      this.assertNotLocked(key);
    }

    // Counted before the check, so parallel requests cannot slip past the limit
    this.count(key);
    let result: T;
    try {
      result = await checkPassword();
    } catch (error) {
      if (!(error instanceof UnauthorizedException)) {
        // Not a wrong password (the database is down, for instance)
        this.uncount(key);
        throw error;
      }
      this.countBurst(ip);
      this.assertNotLocked(key);
      if (this.captchaDue(key, ip)) {
        throw new UnauthorizedException({
          message: error.message,
          ...this.captchaHint(),
        });
      }
      throw error;
    }
    this.clear(key);
    return result;
  }

  /**
   * Runs a two-factor code check, locking the person's code step after ten
   * wrong codes in a row. Each sign-in gives a fresh set of tries, so without
   * this someone who knows the password could go on guessing codes.
   */
  async guardCode<T>(userId: string, checkCode: () => Promise<T>): Promise<T> {
    const key = `2fa:${userId}`;
    this.assertNotLocked(key);
    this.count(key);
    let result: T;
    try {
      result = await checkCode();
    } catch (error) {
      if (!(error instanceof UnauthorizedException)) this.uncount(key);
      throw error;
    }
    this.attempts.delete(key);
    return result;
  }

  /** Notes a wrong password; ten in a second turn the robot check on. */
  private countBurst(ip: string | undefined) {
    if (!ip) return;
    const now = Date.now();
    const recent = (times: number[]) =>
      times.filter((time) => now - time < BURST_MS);
    for (const [other, value] of this.bursts) {
      if (value.captchaUntil <= now && recent(value.times).length === 0) {
        this.bursts.delete(other);
      }
    }
    const entry = this.bursts.get(ip);
    const times = [...recent(entry?.times ?? []), now].slice(-BURST);
    if (times.length >= BURST) {
      this.logger.warn(
        `${BURST} wrong passwords in a second from ${ip}: robot check on`,
      );
    }
    this.bursts.set(ip, {
      times,
      captchaUntil:
        times.length >= BURST
          ? now + BURST_CAPTCHA_MS
          : (entry?.captchaUntil ?? 0),
    });
  }

  /** Forgets the wrong passwords of an address, e.g. after a password reset. */
  clear(email: string) {
    this.attempts.delete(email.trim().toLowerCase());
  }

  private captchaHint() {
    return {
      code: LOGIN_CAPTCHA_CODE,
      details: { siteKey: this.botProtection.getSiteKey() },
    };
  }

  private current(key: string): Attempts | undefined {
    const entry = this.attempts.get(key);
    if (entry && this.expired(entry)) {
      this.attempts.delete(key);
      return undefined;
    }
    return entry;
  }

  private expired(entry: Attempts): boolean {
    const keepMs = entry.count >= LOCK_AFTER ? LOCK_MS : FORGET_MS;
    return Date.now() - entry.lastAt >= keepMs;
  }

  private captchaDue(key: string, ip: string | undefined): boolean {
    if (!this.botProtection.getSiteKey()) return false;
    const burst = ip ? this.bursts.get(ip) : undefined;
    return (
      (this.current(key)?.count ?? 0) >= CAPTCHA_AFTER ||
      (burst?.captchaUntil ?? 0) > Date.now()
    );
  }

  private assertNotLocked(key: string) {
    const entry = this.current(key);
    if (!entry || entry.count < LOCK_AFTER) return;
    const minutes = Math.ceil(
      (entry.lastAt + LOCK_MS - Date.now()) / MINUTE_MS,
    );
    throw new HttpException(
      key.startsWith('2fa:')
        ? `Твърде много грешни кодове. Опитайте след ${minutes} мин.`
        : `Твърде много грешни пароли. Опитайте след ${minutes} мин. или задайте нова парола от „Забравена парола“.`,
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  private count(key: string) {
    const entry = this.current(key);
    if (!entry) {
      // Old entries are dropped here, so the map does not grow without end
      for (const [other, value] of this.attempts) {
        if (this.expired(value)) this.attempts.delete(other);
      }
    }
    this.attempts.set(key, {
      count: (entry?.count ?? 0) + 1,
      lastAt: Date.now(),
    });
  }

  private uncount(key: string) {
    const entry = this.attempts.get(key);
    if (!entry) return;
    if (entry.count <= 1) this.attempts.delete(key);
    else this.attempts.set(key, { ...entry, count: entry.count - 1 });
  }
}
