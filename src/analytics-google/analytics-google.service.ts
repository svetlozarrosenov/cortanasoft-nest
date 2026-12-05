import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BetaAnalyticsDataClient } from '@google-analytics/data';
import { PrismaService } from '../prisma/prisma.service';
import { SaveGoogleAnalyticsConfigDto } from './dto';
import {
  decryptSecret,
  encryptSecret,
} from '../common/utils/secret-crypto.util';

interface ServiceAccountJson {
  client_email?: string;
  private_key?: string;
  project_id?: string;
  type?: string;
}

/**
 * The reports are about the public site. The same Google tag keeps counting
 * after a visitor signs in, so without this filter the dashboard pages of
 * the customers crowd out the marketing pages they are meant to describe.
 */
const INTERNAL_PATH_PREFIXES = [
  '/dashboard',
  '/login',
  '/forgot-password',
  '/reset-password',
  '/case/',
];
const PUBLIC_PAGES_ONLY = {
  notExpression: {
    orGroup: {
      expressions: INTERNAL_PATH_PREFIXES.map((value) => ({
        filter: {
          fieldName: 'pagePath',
          stringFilter: { matchType: 'BEGINS_WITH' as const, value },
        },
      })),
    },
  },
};

@Injectable()
export class AnalyticsGoogleService {
  private readonly logger = new Logger(AnalyticsGoogleService.name);

  constructor(
    private prisma: PrismaService,
    private configService: ConfigService,
  ) {}

  private getFirebaseEnvCredentials(): {
    client_email: string;
    private_key: string;
  } | null {
    const clientEmail = this.configService.get<string>('FIREBASE_CLIENT_EMAIL');
    const privateKey = this.configService.get<string>('FIREBASE_PRIVATE_KEY');
    if (!clientEmail || !privateKey) return null;
    return {
      client_email: clientEmail,
      private_key: privateKey.replace(/\\n/g, '\n'),
    };
  }

  /**
   * The Google service account this installation works with: the one from the
   * environment when present, otherwise the one saved on the Analytics page.
   * Same order as the Analytics client, so both features use one identity.
   */
  async getServiceAccountCredentials(): Promise<{
    client_email: string;
    private_key: string;
  } | null> {
    const fromEnv = this.getFirebaseEnvCredentials();
    if (fromEnv) return fromEnv;
    const config = await this.prisma.googleAnalyticsConfig.findFirst({
      orderBy: { createdAt: 'desc' },
    });
    if (!config?.serviceAccountJsonEncrypted) return null;
    const parsed = JSON.parse(
      decryptSecret(config.serviceAccountJsonEncrypted),
    ) as ServiceAccountJson;
    if (!parsed.client_email || !parsed.private_key) return null;
    return {
      client_email: parsed.client_email,
      private_key: parsed.private_key,
    };
  }

  async getConfig() {
    const config = await this.prisma.googleAnalyticsConfig.findFirst({
      orderBy: { createdAt: 'desc' },
    });
    if (!config) return null;
    return this.toPublicConfig(config);
  }

  /**
   * What the admin page gets. `hasServiceAccount` answers "can the reports be
   * read": a property is set and there is an account to read it with — the
   * one from the environment or a saved key. It used to look only at the
   * saved key, so an installation working with the environment account never
   * got past the setup form.
   */
  private toPublicConfig(config: {
    id: string;
    measurementId: string | null;
    propertyId: string | null;
    serviceAccountEmail: string | null;
    serviceAccountJsonEncrypted: string | null;
    isActive: boolean;
    createdAt: Date;
    updatedAt: Date;
  }) {
    const serverAccount = this.getFirebaseEnvCredentials();
    return {
      id: config.id,
      measurementId: config.measurementId,
      propertyId: config.propertyId,
      serviceAccountEmail:
        serverAccount?.client_email ?? config.serviceAccountEmail,
      hasServiceAccount:
        !!config.propertyId &&
        (!!serverAccount || !!config.serviceAccountJsonEncrypted),
      // The account comes with the installation: no key has to be pasted
      usesServerAccount: !!serverAccount,
      isActive: config.isActive,
      createdAt: config.createdAt,
      updatedAt: config.updatedAt,
    };
  }

  async getPublicMeasurementId(): Promise<string | null> {
    const config = await this.prisma.googleAnalyticsConfig.findFirst({
      orderBy: { createdAt: 'desc' },
    });
    if (!config || !config.isActive) return null;
    return config.measurementId || null;
  }

  async saveConfig(dto: SaveGoogleAnalyticsConfigDto) {
    const measurementId = dto.measurementId?.trim() || null;
    const propertyId = dto.propertyId?.trim() || null;
    const serviceAccountJson = dto.serviceAccountJson?.trim() || null;

    const existing = await this.prisma.googleAnalyticsConfig.findFirst();

    if (!measurementId && !propertyId && !serviceAccountJson && !existing) {
      throw new BadRequestException(
        'Въведете поне Measurement ID или Data API конфигурация',
      );
    }

    let serviceAccountEmail = existing?.serviceAccountEmail ?? null;
    let encryptedJson = existing?.serviceAccountJsonEncrypted ?? null;
    let savedPropertyId = existing?.propertyId ?? null;

    if (serviceAccountJson) {
      let parsed: ServiceAccountJson;
      try {
        parsed = JSON.parse(serviceAccountJson);
      } catch {
        throw new BadRequestException('Невалиден JSON за service account');
      }
      if (
        !parsed.client_email ||
        !parsed.private_key ||
        parsed.type !== 'service_account'
      ) {
        throw new BadRequestException(
          'JSON-ът не изглежда като валиден Google service account ключ',
        );
      }

      const propertyToTest = propertyId || existing?.propertyId;
      if (!propertyToTest) {
        throw new BadRequestException(
          'За Service Account JSON трябва и Property ID',
        );
      }

      await this.testCredentials(propertyToTest, serviceAccountJson);

      encryptedJson = encryptSecret(serviceAccountJson);
      serviceAccountEmail = parsed.client_email;
      savedPropertyId = propertyToTest;
    } else if (propertyId) {
      if (this.getFirebaseEnvCredentials()) {
        await this.testFirebaseCredentials(propertyId);
      }
      savedPropertyId = propertyId;
    }

    const data = {
      measurementId,
      propertyId: savedPropertyId,
      serviceAccountJsonEncrypted: encryptedJson,
      serviceAccountEmail,
      isActive: true,
    };

    const saved = existing
      ? await this.prisma.googleAnalyticsConfig.update({
          where: { id: existing.id },
          data,
        })
      : await this.prisma.googleAnalyticsConfig.create({ data });

    return this.toPublicConfig(saved);
  }

  async deleteConfig() {
    const existing = await this.prisma.googleAnalyticsConfig.findFirst();
    if (!existing) return { success: true };
    await this.prisma.googleAnalyticsConfig.delete({
      where: { id: existing.id },
    });
    return { success: true };
  }

  async getOverview(days: number) {
    const client = await this.getClient();
    const property = `properties/${client.propertyId}`;
    const startDate = `${Math.max(1, Math.min(365, days))}daysAgo`;

    const [summary] = await client.client.runReport({
      property,
      dateRanges: [{ startDate, endDate: 'today' }],
      dimensionFilter: PUBLIC_PAGES_ONLY,
      metrics: [
        { name: 'activeUsers' },
        { name: 'sessions' },
        { name: 'screenPageViews' },
        { name: 'averageSessionDuration' },
        { name: 'bounceRate' },
        { name: 'newUsers' },
      ],
    });

    const [byDate] = await client.client.runReport({
      property,
      dateRanges: [{ startDate, endDate: 'today' }],
      dimensionFilter: PUBLIC_PAGES_ONLY,
      dimensions: [{ name: 'date' }],
      metrics: [
        { name: 'activeUsers' },
        { name: 'sessions' },
        { name: 'screenPageViews' },
      ],
      orderBys: [{ dimension: { dimensionName: 'date' } }],
    });

    const [topPages] = await client.client.runReport({
      property,
      dateRanges: [{ startDate, endDate: 'today' }],
      dimensionFilter: PUBLIC_PAGES_ONLY,
      dimensions: [{ name: 'pagePath' }, { name: 'pageTitle' }],
      metrics: [{ name: 'screenPageViews' }, { name: 'activeUsers' }],
      orderBys: [{ metric: { metricName: 'screenPageViews' }, desc: true }],
      limit: 30,
    });

    const [sources] = await client.client.runReport({
      property,
      dateRanges: [{ startDate, endDate: 'today' }],
      dimensionFilter: PUBLIC_PAGES_ONLY,
      dimensions: [{ name: 'sessionSource' }],
      metrics: [{ name: 'sessions' }],
      orderBys: [{ metric: { metricName: 'sessions' }, desc: true }],
      limit: 10,
    });

    const [countries] = await client.client.runReport({
      property,
      dateRanges: [{ startDate, endDate: 'today' }],
      dimensionFilter: PUBLIC_PAGES_ONLY,
      dimensions: [{ name: 'country' }],
      metrics: [{ name: 'activeUsers' }],
      orderBys: [{ metric: { metricName: 'activeUsers' }, desc: true }],
      limit: 10,
    });

    const [devices] = await client.client.runReport({
      property,
      dateRanges: [{ startDate, endDate: 'today' }],
      dimensionFilter: PUBLIC_PAGES_ONLY,
      dimensions: [{ name: 'deviceCategory' }],
      metrics: [{ name: 'sessions' }],
    });

    return {
      summary: this.singleRowMetrics(summary, [
        'activeUsers',
        'sessions',
        'screenPageViews',
        'averageSessionDuration',
        'bounceRate',
        'newUsers',
      ]),
      byDate: (byDate.rows || []).map((row) => ({
        date: row.dimensionValues?.[0]?.value || '',
        activeUsers: Number(row.metricValues?.[0]?.value || 0),
        sessions: Number(row.metricValues?.[1]?.value || 0),
        pageViews: Number(row.metricValues?.[2]?.value || 0),
      })),
      topPages: this.mergeByPath(
        (topPages.rows || []).map((row) => ({
          path: row.dimensionValues?.[0]?.value || '',
          title: row.dimensionValues?.[1]?.value || '',
          pageViews: Number(row.metricValues?.[0]?.value || 0),
          activeUsers: Number(row.metricValues?.[1]?.value || 0),
        })),
      ),
      sources: (sources.rows || []).map((row) => ({
        source: row.dimensionValues?.[0]?.value || '',
        sessions: Number(row.metricValues?.[0]?.value || 0),
      })),
      countries: (countries.rows || []).map((row) => ({
        country: row.dimensionValues?.[0]?.value || '',
        activeUsers: Number(row.metricValues?.[0]?.value || 0),
      })),
      devices: (devices.rows || []).map((row) => ({
        device: row.dimensionValues?.[0]?.value || '',
        sessions: Number(row.metricValues?.[0]?.value || 0),
      })),
    };
  }

  /**
   * Google returns one row per page and title, so a page whose title was
   * changed in the period shows up twice. One row per page, under the title
   * with the most views.
   */
  private mergeByPath(
    rows: {
      path: string;
      title: string;
      pageViews: number;
      activeUsers: number;
    }[],
  ) {
    const byPath = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      const seen = byPath.get(row.path);
      if (!seen) {
        byPath.set(row.path, { ...row });
        continue;
      }
      if (row.pageViews > seen.pageViews) seen.title = row.title;
      seen.pageViews += row.pageViews;
      // The same visitor can be behind both rows: the larger is the floor
      seen.activeUsers = Math.max(seen.activeUsers, row.activeUsers);
    }
    return [...byPath.values()].sort((a, b) => b.pageViews - a.pageViews);
  }

  async getRealtime() {
    const client = await this.getClient();
    const property = `properties/${client.propertyId}`;

    const [report] = await client.client.runRealtimeReport({
      property,
      metrics: [{ name: 'activeUsers' }],
      dimensions: [{ name: 'country' }],
      limit: 10,
    });

    const [byDevice] = await client.client.runRealtimeReport({
      property,
      metrics: [{ name: 'activeUsers' }],
      dimensions: [{ name: 'deviceCategory' }],
    });

    const total = (report.rows || []).reduce(
      (sum, r) => sum + Number(r.metricValues?.[0]?.value || 0),
      0,
    );

    return {
      activeUsers: total,
      byCountry: (report.rows || []).map((row) => ({
        country: row.dimensionValues?.[0]?.value || '',
        activeUsers: Number(row.metricValues?.[0]?.value || 0),
      })),
      byDevice: (byDevice.rows || []).map((row) => ({
        device: row.dimensionValues?.[0]?.value || '',
        activeUsers: Number(row.metricValues?.[0]?.value || 0),
      })),
    };
  }

  private async getClient(): Promise<{
    client: BetaAnalyticsDataClient;
    propertyId: string;
  }> {
    const config = await this.prisma.googleAnalyticsConfig.findFirst({
      orderBy: { createdAt: 'desc' },
    });
    if (!config || !config.isActive || !config.propertyId) {
      throw new NotFoundException(
        'Google Analytics Data API не е конфигуриран. Моля задайте Property ID.',
      );
    }

    const firebaseCreds = this.getFirebaseEnvCredentials();
    if (firebaseCreds) {
      return {
        client: new BetaAnalyticsDataClient({ credentials: firebaseCreds }),
        propertyId: config.propertyId,
      };
    }

    if (!config.serviceAccountJsonEncrypted) {
      throw new NotFoundException(
        'Google Analytics Data API не е конфигуриран. Моля задайте Service Account JSON.',
      );
    }
    const json = decryptSecret(config.serviceAccountJsonEncrypted);
    return {
      client: this.buildClient(json),
      propertyId: config.propertyId,
    };
  }

  private buildClient(serviceAccountJson: string): BetaAnalyticsDataClient {
    const credentials = JSON.parse(serviceAccountJson);
    return new BetaAnalyticsDataClient({ credentials });
  }

  private async testCredentials(
    propertyId: string,
    serviceAccountJson: string,
  ) {
    try {
      const client = this.buildClient(serviceAccountJson);
      await client.runReport({
        property: `properties/${propertyId}`,
        dateRanges: [{ startDate: '7daysAgo', endDate: 'today' }],
        metrics: [{ name: 'activeUsers' }],
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`GA test failed: ${message}`);
      throw new BadRequestException(
        `Тестът на връзката с Google Analytics се провали: ${message}`,
      );
    }
  }

  private async testFirebaseCredentials(propertyId: string) {
    const creds = this.getFirebaseEnvCredentials();
    if (!creds) return;
    try {
      const client = new BetaAnalyticsDataClient({ credentials: creds });
      await client.runReport({
        property: `properties/${propertyId}`,
        dateRanges: [{ startDate: '7daysAgo', endDate: 'today' }],
        metrics: [{ name: 'activeUsers' }],
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`GA test (Firebase env) failed: ${message}`);
      throw new BadRequestException(
        `Тестът на връзката с Google Analytics (Firebase credentials) се провали: ${message}`,
      );
    }
  }

  private singleRowMetrics(
    report: {
      rows?: { metricValues?: { value?: string | null }[] | null }[] | null;
    },
    metricNames: string[],
  ) {
    const row = report.rows?.[0];
    const values = row?.metricValues || [];
    const out: Record<string, number> = {};
    metricNames.forEach((name, i) => {
      out[name] = Number(values[i]?.value || 0);
    });
    return out;
  }
}
