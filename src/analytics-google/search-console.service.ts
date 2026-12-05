import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { GoogleAuth } from 'google-auth-library';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AnalyticsGoogleService } from './analytics-google.service';

/** The public site whose place in Google this module reports on */
const SITE_HOST = 'cortanasoft.com';
const SITEMAP_URL = `https://${SITE_HOST}/sitemap.xml`;

const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const WEBMASTERS = 'https://www.googleapis.com/webmasters/v3';
const INSPECT_URL =
  'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect';

/** Google keeps about 16 months of search data */
const MAX_HISTORY_DAYS = 480;
/** The last days are still being counted by Google and would look like a drop */
const DATA_LAG_DAYS = 3;
const ALLOWED_DAYS = [28, 90, 180, 365];
/** Upper bound of one check, far above the size of the sitemap */
const MAX_INSPECTED_URLS = 80;
/** Pages asked about in one request: a few seconds of work */
const INSPECT_BATCH = 6;
/** A check nobody continued for this long is forgotten */
const RUN_LIFETIME_MS = 15 * 60 * 1000;

export type SearchConsoleState =
  'ok' | 'noCredentials' | 'apiDisabled' | 'noAccess';

export interface SearchConsoleStatus {
  state: SearchConsoleState;
  /** The address to add as a user of the property in Search Console */
  serviceAccountEmail: string | null;
  /** The property the numbers come from, when connected */
  siteUrl: string | null;
  /** Where the API is switched on, when Google says it is off */
  enableUrl: string | null;
}

export interface Metrics {
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

interface ApiRow extends Metrics {
  keys?: string[];
}

export interface CheckedPage {
  url: string;
  indexed: boolean;
  /** PASS, NEUTRAL or FAIL, as Google reports it */
  verdict: string | null;
  /** Google's own wording of the state, in Bulgarian */
  coverageState: string | null;
  lastCrawlTime: string | null;
  /** The address Google chose as the main one for this page */
  googleCanonical: string | null;
  canonicalMatches: boolean | null;
  robotsTxtState: string | null;
  pageFetchState: string | null;
  crawledAs: string | null;
  /** Kinds of rich results Google found on the page */
  richResults: string[];
  /** Set when Google could not be asked about this page */
  error: string | null;
}

class GoogleApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public reason: string | null,
    public enableUrl: string | null,
  ) {
    super(message);
  }
}

const ymd = (d: Date) =>
  `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;

const daysAgo = (n: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d;
};

const emptyMetrics = (): Metrics => ({
  clicks: 0,
  impressions: 0,
  ctr: 0,
  position: 0,
});

const toMetrics = (row: ApiRow | undefined): Metrics =>
  row
    ? {
        clicks: row.clicks ?? 0,
        impressions: row.impressions ?? 0,
        ctr: row.ctr ?? 0,
        position: row.position ?? 0,
      }
    : emptyMetrics();

@Injectable()
export class SearchConsoleService {
  private readonly logger = new Logger(SearchConsoleService.name);

  constructor(
    private prisma: PrismaService,
    private analytics: AnalyticsGoogleService,
  ) {}

  // ---------- Talking to Google ----------

  /**
   * One signed-in client per service account, kept for the life of the
   * process. Building a new one for every call meant a fresh sign-in to
   * Google each time, which made a check of thirty pages run past the
   * 30 seconds the frontend proxy allows.
   */
  private clients = new Map<string, ReturnType<GoogleAuth['getClient']>>();

  private clientFor(credentials: {
    client_email: string;
    private_key: string;
  }) {
    let client = this.clients.get(credentials.client_email);
    if (!client) {
      client = new GoogleAuth({ credentials, scopes: [SCOPE] }).getClient();
      // A failed sign-in must not be remembered
      client.catch(() => this.clients.delete(credentials.client_email));
      this.clients.set(credentials.client_email, client);
    }
    return client;
  }

  private async request<T>(
    credentials: { client_email: string; private_key: string },
    url: string,
    body?: unknown,
  ): Promise<T> {
    const client = await this.clientFor(credentials);
    try {
      const res = await client.request<T>({
        url,
        method: body === undefined ? 'GET' : 'POST',
        data: body,
      });
      return res.data;
    } catch (err) {
      const e = err as {
        response?: {
          status?: number;
          data?: {
            error?: {
              message?: string;
              status?: string;
              details?: Array<{
                reason?: string;
                metadata?: { activationUrl?: string };
              }>;
            };
          };
        };
        message?: string;
      };
      const error = e.response?.data?.error;
      const detail = error?.details?.find((d) => d.reason);
      throw new GoogleApiError(
        e.response?.status ?? 0,
        error?.message || e.message || 'Google request failed',
        detail?.reason ?? null,
        detail?.metadata?.activationUrl ?? null,
      );
    }
  }

  /**
   * The Search Console property of the public site this account can read.
   * A domain property covers every address of the site, so it is preferred
   * over a URL-prefix one.
   */
  private pickSite(
    sites: Array<{ siteUrl?: string; permissionLevel?: string }>,
  ): string | null {
    const readable = sites
      .filter((s) => s.siteUrl && s.permissionLevel !== 'siteUnverifiedUser')
      .map((s) => s.siteUrl as string);
    const domain = readable.find((u) => u === `sc-domain:${SITE_HOST}`);
    if (domain) return domain;
    return (
      readable.find((u) => {
        try {
          return new URL(u).host.replace(/^www\./, '') === SITE_HOST;
        } catch {
          return false;
        }
      }) ?? null
    );
  }

  async getStatus(): Promise<SearchConsoleStatus> {
    const credentials = await this.analytics.getServiceAccountCredentials();
    if (!credentials) {
      return {
        state: 'noCredentials',
        serviceAccountEmail: null,
        siteUrl: null,
        enableUrl: null,
      };
    }
    const base = { serviceAccountEmail: credentials.client_email };
    try {
      const data = await this.request<{
        siteEntry?: Array<{ siteUrl?: string; permissionLevel?: string }>;
      }>(credentials, `${WEBMASTERS}/sites`);
      const siteUrl = this.pickSite(data.siteEntry ?? []);
      return {
        ...base,
        state: siteUrl ? 'ok' : 'noAccess',
        siteUrl,
        enableUrl: null,
      };
    } catch (err) {
      if (err instanceof GoogleApiError && err.status === 403) {
        const disabled =
          err.reason === 'SERVICE_DISABLED' ||
          /disabled|not been used/i.test(err.message);
        return {
          ...base,
          state: disabled ? 'apiDisabled' : 'noAccess',
          siteUrl: null,
          enableUrl: disabled ? err.enableUrl : null,
        };
      }
      this.logger.error(
        `Search Console status failed: ${(err as Error).message}`,
      );
      throw new ServiceUnavailableException(
        'Google Search Console не отговаря. Опитайте отново след малко.',
      );
    }
  }

  /** Credentials and property, or a clear refusal when not connected */
  private async connect() {
    const credentials = await this.analytics.getServiceAccountCredentials();
    const status = await this.getStatus();
    if (!credentials || status.state !== 'ok' || !status.siteUrl) {
      throw new BadRequestException({
        message: 'Google Search Console не е свързан.',
        code: 'SEARCH_CONSOLE_NOT_CONNECTED',
      });
    }
    return { credentials, siteUrl: status.siteUrl };
  }

  private fail(err: unknown, what: string): never {
    this.logger.error(
      `Search Console ${what} failed: ${(err as Error).message}`,
    );
    throw new ServiceUnavailableException(
      'Google Search Console не върна данни. Опитайте отново след малко.',
    );
  }

  // ---------- Search performance ----------

  async getOverview(daysParam: number) {
    const days = ALLOWED_DAYS.includes(daysParam) ? daysParam : 28;
    const { credentials, siteUrl } = await this.connect();

    const end = daysAgo(DATA_LAG_DAYS);
    const start = daysAgo(DATA_LAG_DAYS + days - 1);
    const prevEnd = daysAgo(DATA_LAG_DAYS + days);
    const prevStart = daysAgo(DATA_LAG_DAYS + 2 * days - 1);
    // A previous period of the same length must fit in what Google keeps
    const hasPrevious = DATA_LAG_DAYS + 2 * days <= MAX_HISTORY_DAYS;

    const url = `${WEBMASTERS}/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
    const query = (
      from: Date,
      to: Date,
      dimensions: string[],
      rowLimit: number,
    ) =>
      this.request<{ rows?: ApiRow[] }>(credentials, url, {
        startDate: ymd(from),
        endDate: ymd(to),
        dimensions,
        rowLimit,
      }).then((r) => r.rows ?? []);
    const previous = (dimensions: string[], rowLimit: number) =>
      hasPrevious
        ? query(prevStart, prevEnd, dimensions, rowLimit)
        : Promise.resolve([] as ApiRow[]);

    try {
      const [
        totals,
        prevTotals,
        byDate,
        queries,
        prevQueries,
        pages,
        prevPages,
        countries,
        devices,
        pageQueries,
      ] = await Promise.all([
        query(start, end, [], 1),
        previous([], 1),
        query(start, end, ['date'], days),
        query(start, end, ['query'], 500),
        previous(['query'], 1000),
        query(start, end, ['page'], 200),
        previous(['page'], 200),
        query(start, end, ['country'], 15),
        query(start, end, ['device'], 5),
        query(start, end, ['page', 'query'], 2000),
      ]);

      const withPrevious = (rows: ApiRow[], prevRows: ApiRow[]) => {
        const prevByKey = new Map(
          prevRows.map((r) => [r.keys?.[0] ?? '', toMetrics(r)]),
        );
        return rows.map((r) => {
          const key = r.keys?.[0] ?? '';
          return {
            key,
            ...toMetrics(r),
            previous: prevByKey.get(key) ?? null,
          };
        });
      };

      // What people searched for when each page was shown
      const queriesByPage: Record<
        string,
        Array<Metrics & { query: string }>
      > = {};
      for (const row of pageQueries) {
        const page = row.keys?.[0] ?? '';
        const list = (queriesByPage[page] ??= []);
        list.push({ query: row.keys?.[1] ?? '', ...toMetrics(row) });
      }
      for (const page of Object.keys(queriesByPage)) {
        queriesByPage[page] = queriesByPage[page]
          .sort((a, b) => b.impressions - a.impressions)
          .slice(0, 15);
      }

      return {
        siteUrl,
        days,
        startDate: ymd(start),
        endDate: ymd(end),
        hasPrevious,
        totals: toMetrics(totals[0]),
        previousTotals: hasPrevious ? toMetrics(prevTotals[0]) : null,
        byDate: byDate.map((r) => ({
          date: r.keys?.[0] ?? '',
          ...toMetrics(r),
        })),
        queries: withPrevious(queries, prevQueries),
        pages: withPrevious(pages, prevPages),
        queriesByPage,
        countries: countries.map((r) => ({
          country: r.keys?.[0] ?? '',
          ...toMetrics(r),
        })),
        devices: devices.map((r) => ({
          device: r.keys?.[0] ?? '',
          ...toMetrics(r),
        })),
      };
    } catch (err) {
      this.fail(err, 'overview');
    }
  }

  // ---------- Indexing ----------

  private async readSitemapUrls(): Promise<string[]> {
    const res = await fetch(SITEMAP_URL, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new ServiceUnavailableException(
        'Картата на сайта (sitemap.xml) не можа да се прочете.',
      );
    }
    const xml = await res.text();
    const urls = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)]
      .map((m) => m[1].replace(/&amp;/g, '&'))
      .filter((u) => {
        try {
          return new URL(u).host === SITE_HOST;
        } catch {
          return false;
        }
      });
    return [...new Set(urls)].slice(0, MAX_INSPECTED_URLS);
  }

  private async inspect(
    credentials: { client_email: string; private_key: string },
    siteUrl: string,
    pageUrl: string,
  ): Promise<CheckedPage> {
    const blank: CheckedPage = {
      url: pageUrl,
      indexed: false,
      verdict: null,
      coverageState: null,
      lastCrawlTime: null,
      googleCanonical: null,
      canonicalMatches: null,
      robotsTxtState: null,
      pageFetchState: null,
      crawledAs: null,
      richResults: [],
      error: null,
    };
    try {
      const data = await this.request<{
        inspectionResult?: {
          indexStatusResult?: {
            verdict?: string;
            coverageState?: string;
            lastCrawlTime?: string;
            googleCanonical?: string;
            userCanonical?: string;
            robotsTxtState?: string;
            pageFetchState?: string;
            crawledAs?: string;
          };
          richResultsResult?: {
            detectedItems?: Array<{ richResultType?: string }>;
          };
        };
      }>(credentials, INSPECT_URL, {
        inspectionUrl: pageUrl,
        siteUrl,
        languageCode: 'bg',
      });
      const index = data.inspectionResult?.indexStatusResult ?? {};
      const same = (a: string, b: string) =>
        a.replace(/\/$/, '') === b.replace(/\/$/, '');
      return {
        ...blank,
        indexed: index.verdict === 'PASS',
        verdict: index.verdict ?? null,
        coverageState: index.coverageState ?? null,
        lastCrawlTime: index.lastCrawlTime ?? null,
        googleCanonical: index.googleCanonical ?? null,
        canonicalMatches: index.googleCanonical
          ? same(index.googleCanonical, pageUrl)
          : null,
        robotsTxtState: index.robotsTxtState ?? null,
        pageFetchState: index.pageFetchState ?? null,
        crawledAs: index.crawledAs ?? null,
        richResults: [
          ...new Set(
            (data.inspectionResult?.richResultsResult?.detectedItems ?? [])
              .map((i) => i.richResultType)
              .filter((t): t is string => !!t),
          ),
        ],
      };
    } catch (err) {
      return { ...blank, error: (err as Error).message };
    }
  }

  /**
   * Checks in progress, by id. Google takes several seconds per page, so one
   * request for the whole sitemap would outlive the 30 seconds the frontend
   * proxy allows. The admin page asks for the pages a few at a time instead
   * and the result is saved once, when the last ones are in. Kept in memory:
   * a restart only loses a check that was running, and it is started again.
   */
  private runs = new Map<
    string,
    {
      startedAt: number;
      siteUrl: string;
      urls: string[];
      pages: CheckedPage[];
    }
  >();

  async startIndexCheck() {
    const { siteUrl } = await this.connect();
    const urls = await this.readSitemapUrls();
    if (urls.length === 0) {
      throw new BadRequestException('В картата на сайта няма страници.');
    }
    // Abandoned checks are dropped when the next one starts
    for (const [id, run] of this.runs) {
      if (Date.now() - run.startedAt > RUN_LIFETIME_MS) this.runs.delete(id);
    }
    const runId = randomUUID();
    this.runs.set(runId, { startedAt: Date.now(), siteUrl, urls, pages: [] });
    return { runId, total: urls.length };
  }

  /** Asks Google about the next few pages of a check; saves it when done */
  async continueIndexCheck(runId: string) {
    const run = this.runs.get(runId);
    if (!run) {
      throw new BadRequestException({
        message: 'Проверката е прекъсната. Започнете я отново.',
        code: 'SEO_CHECK_GONE',
      });
    }
    const credentials = await this.analytics.getServiceAccountCredentials();
    if (!credentials) {
      throw new BadRequestException('Google Search Console не е свързан.');
    }

    const batch = run.urls.slice(
      run.pages.length,
      run.pages.length + INSPECT_BATCH,
    );
    const checked = await Promise.all(
      batch.map((url) => this.inspect(credentials, run.siteUrl, url)),
    );
    run.pages.push(...checked);

    if (run.pages.length < run.urls.length) {
      return {
        finished: false,
        done: run.pages.length,
        total: run.urls.length,
      };
    }

    this.runs.delete(runId);
    const pages = run.pages;
    // A check where Google answered for no page says nothing about the index:
    // saving it would draw a false drop to zero in the history.
    if (pages.every((p) => p.error)) {
      this.logger.error(`Index check failed for every page: ${pages[0].error}`);
      throw new ServiceUnavailableException(
        'Google не отговори за нито една страница. Опитайте отново след малко.',
      );
    }
    await this.prisma.seoIndexSnapshot.create({
      data: {
        total: pages.length,
        indexed: pages.filter((p) => p.indexed).length,
        pages: pages as unknown as Prisma.InputJsonValue,
      },
    });
    return { finished: true, done: pages.length, total: pages.length };
  }

  async getIndexing() {
    const { credentials, siteUrl } = await this.connect();

    let sitemaps: Array<{
      path: string;
      lastSubmitted: string | null;
      lastDownloaded: string | null;
      isPending: boolean;
      errors: number;
      warnings: number;
      submitted: number;
    }> = [];
    try {
      const data = await this.request<{
        sitemap?: Array<{
          path?: string;
          lastSubmitted?: string;
          lastDownloaded?: string;
          isPending?: boolean;
          errors?: string;
          warnings?: string;
          contents?: Array<{ submitted?: string }>;
        }>;
      }>(
        credentials,
        `${WEBMASTERS}/sites/${encodeURIComponent(siteUrl)}/sitemaps`,
      );
      sitemaps = (data.sitemap ?? []).map((s) => ({
        path: s.path ?? '',
        lastSubmitted: s.lastSubmitted ?? null,
        lastDownloaded: s.lastDownloaded ?? null,
        isPending: !!s.isPending,
        errors: Number(s.errors ?? 0),
        warnings: Number(s.warnings ?? 0),
        submitted: (s.contents ?? []).reduce(
          (sum, c) => sum + Number(c.submitted ?? 0),
          0,
        ),
      }));
    } catch (err) {
      this.fail(err, 'sitemaps');
    }

    const [latest, history] = await Promise.all([
      this.prisma.seoIndexSnapshot.findFirst({
        orderBy: { checkedAt: 'desc' },
      }),
      this.prisma.seoIndexSnapshot.findMany({
        orderBy: { checkedAt: 'desc' },
        take: 120,
        select: { checkedAt: true, total: true, indexed: true },
      }),
    ]);

    return {
      siteUrl,
      sitemaps,
      latest: latest
        ? {
            checkedAt: latest.checkedAt,
            total: latest.total,
            indexed: latest.indexed,
            pages: latest.pages as unknown as CheckedPage[],
          }
        : null,
      history: history.reverse(),
    };
  }
}
