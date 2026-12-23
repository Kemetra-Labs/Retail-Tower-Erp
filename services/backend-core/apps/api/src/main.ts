// instrumentation MUST be first: registers the OTel MeterProvider before
// any module that creates instruments at load time (api.metrics.ts, etc.).
import "./instrumentation";
import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { assertPricingAuthoritySupported } from "@data-pulse-2/db";
import { type Logger } from "@data-pulse-2/shared";
import cookieParser from "cookie-parser";
import helmet from "helmet";

import { AppModule } from "./app.module";
import { GlobalExceptionFilter } from "./common/exception.filter";
import { registerJsonBodyParsers } from "./common/json-body-limits";
import { checkTrustProxyConfig, resolveTrustProxySetting } from "./common/trust-proxy";
import { LoggingInterceptor } from "./common/logging.interceptor";
import { getRootLogger } from "./common/root-logger.module";
import { RequestIdInterceptor } from "./common/request-id.interceptor";
import { ZodValidationPipe } from "./common/zod-validation.pipe";
import { assertPublicAuthKeySecretConfigured } from "./auth/public-auth-key-secret";
import { AuthTokenRepository } from "./auth/auth-token.repository";
import { connectorSnapshotCallerAuthorizer } from "./auth/connector-snapshot-preauth";
import { posDeviceCallerAuthorizer } from "./auth/device-body-preauth";
import { DeviceRepository } from "./pos-operators/device.repository";
import { SessionRepository } from "./auth/session.repository";
import { assertDeploymentEnvironmentConfigured } from "./common/deployment-environment";
import { loadOpenApiContracts } from "./openapi/loader";
import { importUploadPassthrough } from "./catalog/catalog-import/import-upload-intake.guard";
import { logoUploadPassthrough } from "./tenant-branding/logo-body";

async function bootstrap(): Promise<void> {
  // RT-152: production must declare which deployment environment it is, before
  // any provider starts, so the connector feed gate can never run unconfigured.
  assertDeploymentEnvironmentConfigured();
  // RT-1043: the public-auth rate-limit keys are HMAC'd under a server secret. A
  // deployed environment without a usable one stops here, never as a 500 at sign-in.
  assertPublicAuthKeySecretConfigured();

  // OTel SDK is already running (started by ./instrumentation, which is
  // imported as the very first module in this file). The PrometheusExporter
  // listener is up on METRICS_PORT (default 9464) before any AppModule
  // provider creates an OTel instrument, so all instruments resolve to live
  // SDK counters/histograms rather than dead ProxyCounters.

  // One root logger, shared with the app-wide ROOT_LOGGER provider (RT-124).
  const rootLogger: Logger = getRootLogger();

  // Fail-fast on malformed contracts. Constitution IV — contracts are the
  // source of truth; we'd rather refuse to start than serve traffic against
  // a corrupted spec.
  const contracts = loadOpenApiContracts();
  rootLogger.info(
    { count: contracts.length, ids: contracts.map((c) => c.id) },
    "openapi contracts loaded",
  );

  // RTV-21 (spec 044 R2): a build without full pricing support never starts while a tenant's
  // pricing authority is not `legacy`. Runs before Nest creates any provider.
  const pricingGuard = await assertPricingAuthoritySupported(process.env["DATABASE_URL"]);
  rootLogger.info(pricingGuard, "pricing startup guard passed");

  const app: NestExpressApplication = await NestFactory.create(AppModule, { bufferLogs: true });

  // Trust the first reverse-proxy hop (Caddy / LB) so req.ip reflects the
  // real client IP. Without this, rate-limit buckets and audit events all
  // key on the proxy's internal address. The hop count MUST match the
  // deployment topology; `1` is correct for the single-Caddy template.
  // Do not trust forwarded headers unless the deployment explicitly declares
  // its proxy topology. Direct clients therefore cannot select their own
  // rate-limit bucket with X-Forwarded-For.
  // RT-624: warn at boot when a deployed environment leaves TRUST_PROXY unset
  // (fail-fast only with the explicit TRUST_PROXY_REQUIRED=true opt-in).
  // RT-625: refuse boot for TRUST_PROXY=true, and for false behind a proxy.
  const trustProxyCheck = checkTrustProxyConfig();
  if (trustProxyCheck.warn) rootLogger.warn(trustProxyCheck.message);
  const expressApp = app.getHttpAdapter().getInstance() as { set(key: string, value: unknown): void };
  expressApp.set("trust proxy", resolveTrustProxySetting());

  // CORS — explicit allowlist from ALLOWED_ORIGINS (comma-separated).
  // Defaults to disabled (no cross-origin requests allowed). The dashboard
  // frontend origin must be added to this list when deployed.
  const allowedOrigins = (process.env["ALLOWED_ORIGINS"] ?? "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  if (allowedOrigins.length > 0) {
    app.enableCors({
      origin: allowedOrigins,
      credentials: true,
      methods: ["GET", "POST", "PATCH", "PUT", "DELETE"],
    });
  }

  // Express middleware
  app.use(cookieParser());
  app.use(helmet());
  // RT-473 S2: the logo upload routes take raw bytes under any Content-Type;
  // this must run before every body parser: the JSON parsers registered on
  // the next line and Nest's urlencoded parser (registered at init).
  app.use(logoUploadPassthrough);
  // RT-1505: the product import upload takes raw bytes the same way (5 MiB, read after the route guards).
  app.use(importUploadPassthrough);
  // RT-1284: a 32 MiB JSON limit for binViewReportSnapshot only; every other
  // route keeps the 100 kB default (sizing in common/json-body-limits.ts).
  // Keep this AFTER logoUploadPassthrough, or a logo upload sent as
  // application/json is consumed by the JSON parser.
  // RT-1295: a large snapshot body is read only after its caller passes the
  // route's connector guards on its headers alone.
  // RT-1312 Phase 3(b): a 256 kB limit for posQuarantineSale; a large upload
  // body is read only after its caller passes PosDeviceAuthGuard on its
  // headers alone.
  registerJsonBodyParsers(
    app,
    connectorSnapshotCallerAuthorizer(
      app.get(SessionRepository, { strict: false }),
      app.get(AuthTokenRepository, { strict: false }),
    ),
    posDeviceCallerAuthorizer(app.get(DeviceRepository, { strict: false })),
  );

  // Global interceptors — RequestIdInterceptor must run first so the others
  // can read request.requestId.
  app.useGlobalInterceptors(
    new RequestIdInterceptor(),
    new LoggingInterceptor(rootLogger),
  );

  // Global exception filter — every uncaught error formatted into the
  // shared envelope shape.
  app.useGlobalFilters(new GlobalExceptionFilter());

  // Global Zod validation pipe — no-op when no schema is attached. Per-
  // route bodies attach their own schema via `@Body(new ZodValidationPipe(SignInSchema))`.
  app.useGlobalPipes(new ZodValidationPipe());

  app.enableShutdownHooks();

  const port = Number(process.env["PORT"] ?? 3000);
  await app.listen(port);
  rootLogger.info({ port }, "api listening");
}

if (require.main === module) {
  bootstrap().catch((err: unknown) => {
    // eslint-disable-next-line no-console
    console.error("api: bootstrap failed", err);
    process.exit(1);
  });
}

export { bootstrap };
