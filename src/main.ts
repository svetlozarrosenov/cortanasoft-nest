import { config } from 'dotenv';

// Единственият env файл е .env — локално и на прод. Трябва да се зареди
// преди импортите на модулите, които четат process.env.
config();

import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/filters/http-exception.filter';
import { assertEncryptionKeyConfigured } from './common/utils/secret-crypto.util';

async function bootstrap() {
  // Без ENCRYPTION_KEY не стартираме — тайните в базата не зависят от
  // ключа за сесиите (виж deploy/README.md).
  assertEncryptionKeyConfigured();

  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn', 'log', 'debug'],
    // Keeps the untouched request body next to the parsed one: the Stripe
    // webhook signature is checked against the exact bytes Stripe sent
    rawBody: true,
  });

  const isProduction = process.env.NODE_ENV === 'production';

  // Security headers (HSTS, X-Frame-Options, X-Content-Type-Options, etc.).
  // CSP is left off because this is a JSON/file API, not an HTML app, and a
  // strict CSP adds no protection here. CORP is 'cross-origin' so served
  // assets (e.g. company logos) can still be embedded on the public site.
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      crossOriginEmbedderPolicy: false,
    }),
  );

  app.use(cookieParser());

  // Доверени проксита за X-Forwarded-For (req.ip → реалният клиент; ползва се
  // от rate limit-а, Meta CAPI и логовете). Пътят на една заявка от сайта е
  // браузър → nginx на фронтенда → Next.js rewrite → nginx на бекенда → тук,
  // т.е. ДВЕ машини преди нас. С „trust proxy = 1" req.ip ставаше адресът на
  // фронтенд сървъра за всички посетители. Доверяваме се на loopback/частните
  // мрежи (nginx в docker) и на адресите от TRUSTED_PROXY_IPS (фронтенд сървъра).
  const expressApp = app.getHttpAdapter().getInstance();
  const trustedProxies = [
    'loopback',
    'linklocal',
    'uniquelocal',
    ...(process.env.TRUSTED_PROXY_IPS || '')
      .split(',')
      .map((ip) => ip.trim())
      .filter(Boolean),
  ];
  expressApp.set('trust proxy', trustedProxies);

  // Разрешени произходи = FRONTEND_URL + CORS_ORIGINS (списък със запетаи).
  // Нищо не е вградено в кода: локалните адреси се описват в .env.
  const allowedOrigins = Array.from(
    new Set(
      [process.env.FRONTEND_URL, ...(process.env.CORS_ORIGINS || '').split(',')]
        .map((o) => (o || '').trim().replace(/\/+$/, ''))
        .filter(Boolean),
    ),
  );

  app.enableCors({
    origin: (origin, callback) => {
      // Allow requests with no origin (native mobile apps, Postman, etc.).
      // Browsers always send an Origin on cross-origin requests, so this only
      // matches non-browser clients and is not a CSRF vector.
      if (!origin) {
        return callback(null, true);
      }

      // Allow local network IPs (192.168.x.x, 10.x.x.x, 172.16-31.x.x) only in
      // development. In production this would let any page served from a private
      // IP (guest wifi, compromised IoT, DNS-rebinding) make credentialed calls.
      const isLocalNetwork =
        !isProduction &&
        /^http:\/\/(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.)\d+\.\d+:\d+$/.test(
          origin,
        );

      if (
        allowedOrigins.includes(origin.replace(/\/+$/, '')) ||
        isLocalNetwork
      ) {
        callback(null, true);
      } else {
        callback(new Error('Not allowed by CORS'));
      }
    },
    credentials: true,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
    }),
  );

  // Global exception filter - logs all errors
  app.useGlobalFilters(new AllExceptionsFilter());

  app.setGlobalPrefix('api');

  const port = process.env.PORT || 3001;
  // Listen on all network interfaces (0.0.0.0) for local network access
  await app.listen(port, '0.0.0.0');
  console.log(`🚀 Server running on http://0.0.0.0:${port}`);
}
bootstrap();
