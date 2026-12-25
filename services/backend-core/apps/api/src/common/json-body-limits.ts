/**
 * JSON request-body limits (RT-1284).
 *
 * Every route keeps body-parser's default JSON limit (100 kB). Four routes get
 * larger, route-scoped limits (the others are described below). The first is
 * the stock-view snapshot report
 * `binViewReportSnapshot`
 * (`POST /api/connector/v1/erpnext/bin-view-requests/{requestRef}/snapshot`,
 * `erpnext-connector/stock-view.yaml` 1.4.0-draft). A legal report window is far
 * above 100 kB, and the default would refuse it with 413 before validation.
 *
 * Largest legal window under the contract, as the Connector sends it
 * (`requests.post(json=...)`: `json.dumps` with `ensure_ascii=True` and
 * `", "` / `": "` separators), every string at its maximum length:
 *   500 entries; Item name and `stockUom` 140 characters each; quantity
 *   23 characters; `tracking` with 200 Batches per entry, each Batch name
 *   140 characters.
 *   - ASCII names:                    27,640,156 bytes (about 26.4 MiB)
 *   - Arabic names (`\uXXXX` escapes): 98,340,156 bytes (about 93.8 MiB)
 *   - the same window without `tracking`: 241,156 bytes (ASCII) to 941,156
 *     bytes (Arabic), already above 100 kB.
 *
 * Limit: 32 MiB (captain decision under owner delegation, RT-1284 comment
 * 16231). It covers every legal window with ASCII names, with a 21% margin over
 * 27,640,156 bytes. Accepted pilot limit: a window close to the contract maximum
 * with long non-ASCII names can exceed it and fails closed with 413 before
 * validation (nothing is recorded). The follow-up, if a tenant hits it, is a
 * per-window byte or Batch budget in the contract, a separate gated issue.
 * 128 MiB was refused: body parsing runs before the route's guards, so a large
 * limit is only safe with the pre-authentication below.
 *
 * Pre-authentication (RT-1295): a large snapshot body (above 100 kB, chunked or
 * compressed) is read only after its caller is authorized from the request
 * headers alone, with the route's own guards (`ConnectorAuthGuard`, then
 * `ConnectorEnvironmentGuard`; see `auth/connector-snapshot-preauth.ts`). A
 * refused caller gets the guard's 401 or 403 with `Connection: close` before a
 * single body byte is read, and never takes a slot of the concurrency bound.
 * Bodies of at most 100 kB are not pre-authenticated: they cost no more than on
 * any other route, and the route's guards still run before the handler.
 *
 * Concurrency bound (captain decision, RT-1284 comment 16234; CodeRabbit PR
 * #435): many concurrent 32 MiB bodies could exhaust memory. At most
 * `BIN_VIEW_SNAPSHOT_MAX_LARGE_BODIES` (2) authorized snapshot bodies above
 * 100 kB (or chunked, or compressed) are read at once; a further authorized
 * one gets 503 `snapshot_busy` with `Retry-After` before its body is read.
 * Worst case is about 2 x 32 MiB x the parse overhead. Only an authorized
 * connector can hold a slot (RT-1295), so an unauthenticated caller can no
 * longer block real inventory snapshots.
 *
 * Another route-scoped limit (RT-1312 Phase 3(b), decision P5): the POS sale
 * quarantine upload `posQuarantineSale` (`POST /api/pos/v1/quarantined-sales`,
 * `pos-sales/sale-quarantine.yaml`) gets 256 kB, because it wraps a whole
 * capture body (up to about 250 kB), including one whose capture was refused
 * with 413. As RT-1284 requires for a raised limit, a large upload body (above
 * 100 kB, chunked or compressed) is read only after its caller passes the
 * route's device guard on its headers alone (`auth/device-body-preauth.ts`).
 * There is NO concurrency bound on this route (the contract has no 503): 256
 * kB per request costs about the same as the many concurrent 100 kB bodies any
 * route already accepts, and only an authenticated device gets that far.
 *
 * A raw (non-JSON) upload route is NOT sized here (RT-1505, spec 049 §8.5): the
 * product import `consoleUploadCatalogImport` (`POST /api/v1/catalog/imports`)
 * takes 5 MiB of file bytes under any `Content-Type`. Like the tenant logo, its
 * passthrough (`importUploadPassthrough`, registered in main.ts before these
 * parsers) keeps every body parser off the route, and its own guard reads the
 * stream (`common/raw-body.ts`) only after the session, tenant and role guards
 * have passed on headers alone (the RT-1295 rule), with a concurrency bound
 * of four bodies at once (`import-upload.gate.ts`): one more is a 429 with
 * `Retry-After` before its body is read.
 */
import { PayloadTooLargeException } from "@nestjs/common";
import { errorEnvelope, newId } from "@data-pulse-2/shared";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { NextFunction, Request, Response } from "express";
import type { IncomingMessage } from "node:http";

/** 32 MiB, in bytes. */
export const BIN_VIEW_SNAPSHOT_JSON_LIMIT_BYTES = 32 * 1024 * 1024;

/**
 * RT-1288: the stock-import report `stockImportReportRows`
 * (`POST /api/connector/v1/erpnext/stock-import-requests/{requestRef}/report`,
 * `erpnext-connector/stock-import.yaml`). Largest legal report: 100 rows, every
 * string at its maximum length (140 characters; the contract's 18 row fields).
 * As the Connector sends it (`json.dumps`, `ensure_ascii=True`) that is about
 * 0.24 MB with ASCII names and about 1.2 MB with Arabic names (`\uXXXX`), both
 * above the 100 kB default, which would refuse a legal page with 413 before
 * validation. 2 MiB covers both with a margin. It shares the pre-authentication
 * of the bin-view snapshot (RT-1295): a body above 100 kB is read only after
 * its caller passes the route's guards. It takes no slot of the snapshot's
 * concurrency bound (a 2 MiB body is cheap, and the stock-import contract has
 * no 503 `snapshot_busy`).
 */
export const STOCK_IMPORT_REPORT_JSON_LIMIT_BYTES = 2 * 1024 * 1024;

/**
 * RTV-42: the supplier balance report `supplierBalanceSubmitReport`
 * (`POST /api/connector/v1/erpnext/supplier-balance-requests/{requestRef}/report`,
 * `erpnext-connector/supplier-balance-feed.yaml`): the contract's 8 MiB for at most 10,000 rows. It is
 * pre-authenticated as the snapshot is and, being large, takes a slot of the same concurrency bound; its contract has
 * the 503 `snapshot_busy`.
 */
export const SUPPLIER_BALANCE_REPORT_JSON_LIMIT_BYTES = 8 * 1024 * 1024;

/**
 * RTV-147: the item setup report `itemSetupSubmitReport`
 * (`POST /api/connector/v1/erpnext/item-setup-requests/{requestRef}/report`, `erpnext-connector/item-setup-feed.yaml`).
 * Largest legal report: 100 products with 10 candidates each, every string at 140 characters: about 1 MB with ASCII names
 * and 3.8 MB with Arabic names (`\uXXXX`). It is pre-authenticated and takes no slot, like the stock-import report.
 */
export const ITEM_SETUP_REPORT_JSON_LIMIT_BYTES = 4 * 1024 * 1024;

/** body-parser's default JSON limit, "100kb" = 102,400 bytes. */
const DEFAULT_JSON_LIMIT_BYTES = 100 * 1024;

/** How many snapshot bodies above 100 kB may be read at once. */
export const BIN_VIEW_SNAPSHOT_MAX_LARGE_BODIES = 2;

/** `Retry-After` (seconds) on a 503 `snapshot_busy`. */
const BIN_VIEW_SNAPSHOT_RETRY_AFTER_SECONDS = 5;

/**
 * `binViewReportSnapshot`, case-insensitive with an optional trailing slash, as
 * Express routing is. Any request it does not match falls to the 100 kB default
 * (fails closed).
 */
const BIN_VIEW_SNAPSHOT_PATH_RE =
  /^\/api\/connector\/v1\/erpnext\/bin-view-requests\/[^/]+\/snapshot\/?$/i;

/** 256 kB (decision P5), in bytes. */
export const QUARANTINE_UPLOAD_JSON_LIMIT_BYTES = 256 * 1024;

/** `posQuarantineSale`, case-insensitive with an optional trailing slash, as Express routing is. */
const QUARANTINE_UPLOAD_PATH_RE = /^\/api\/pos\/v1\/quarantined-sales\/?$/i;

/** `stockImportReportRows` (RT-1288), matched as the snapshot path is. */
const STOCK_IMPORT_REPORT_PATH_RE =
  /^\/api\/connector\/v1\/erpnext\/stock-import-requests\/[^/]+\/report\/?$/i;

/** `supplierBalanceSubmitReport` (RTV-42), matched as the snapshot path is. */
const SUPPLIER_BALANCE_REPORT_PATH_RE =
  /^\/api\/connector\/v1\/erpnext\/supplier-balance-requests\/[^/]+\/report\/?$/i;

/** `itemSetupSubmitReport` (RTV-147), matched as the snapshot path is. */
const ITEM_SETUP_REPORT_PATH_RE = /^\/api\/connector\/v1\/erpnext\/item-setup-requests\/[^/]+\/report\/?$/i;

type RoutedRequest = IncomingMessage & { path?: string };

/** The media type of `Content-Type`, lower-cased, without parameters. */
function mediaType(req: IncomingMessage): string {
  const header = req.headers["content-type"] ?? "";
  return header.split(";")[0]?.trim().toLowerCase() ?? "";
}

/**
 * True for a JSON body on `POST binViewReportSnapshot`. Used as the
 * body-parser `type` test, so the 32 MiB parser parses that route only, and
 * only the `application/json` media type. The check reads the media type
 * before any `;` and does not validate the parameters, so it is slightly
 * looser than the default parser's type-is test (for example it takes
 * `application/json;`). That only affects this route: the body is then parsed
 * and the DTO still validates it.
 */
export function isBinViewSnapshotJson(req: RoutedRequest): boolean {
  return (
    req.method === "POST" &&
    typeof req.path === "string" &&
    BIN_VIEW_SNAPSHOT_PATH_RE.test(req.path) &&
    mediaType(req) === "application/json"
  );
}

/** True for a JSON body on `POST posQuarantineSale` (the same media-type test as the snapshot route). */
export function isQuarantineUploadJson(req: RoutedRequest): boolean {
  return (
    req.method === "POST" &&
    typeof req.path === "string" &&
    QUARANTINE_UPLOAD_PATH_RE.test(req.path) &&
    mediaType(req) === "application/json"
  );
}

/** True for a JSON body on `POST stockImportReportRows` (RT-1288; see `isBinViewSnapshotJson`). */
export function isStockImportReportJson(req: RoutedRequest): boolean {
  return (
    req.method === "POST" &&
    typeof req.path === "string" &&
    STOCK_IMPORT_REPORT_PATH_RE.test(req.path) &&
    mediaType(req) === "application/json"
  );
}

/** True for a JSON body on `POST supplierBalanceSubmitReport` (RTV-42; see `isBinViewSnapshotJson`). */
export function isSupplierBalanceReportJson(req: RoutedRequest): boolean {
  return (
    req.method === "POST" &&
    typeof req.path === "string" &&
    SUPPLIER_BALANCE_REPORT_PATH_RE.test(req.path) &&
    mediaType(req) === "application/json"
  );
}

/** True for a JSON body on `POST itemSetupSubmitReport` (RTV-147; see `isBinViewSnapshotJson`). */
export function isItemSetupReportJson(req: RoutedRequest): boolean {
  return (
    req.method === "POST" &&
    typeof req.path === "string" &&
    ITEM_SETUP_REPORT_PATH_RE.test(req.path) &&
    mediaType(req) === "application/json"
  );
}

/** A connector report route with a raised limit: the large-body gate applies to all of them. */
function isLargeLimitConnectorJson(req: RoutedRequest): boolean {
  return (
    isBinViewSnapshotJson(req) ||
    isStockImportReportJson(req) ||
    isSupplierBalanceReportJson(req) ||
    isItemSetupReportJson(req)
  );
}

/** body-parser's error for a body above `limit` (an http-errors 413). */
function isBodyTooLarge(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { type?: unknown }).type === "entity.too.large" &&
    (err as { status?: unknown }).status === 413
  );
}

/**
 * Express error middleware placed right after the JSON parsers: turns
 * body-parser's 413 into a Nest `PayloadTooLargeException`. Without it the
 * global exception filter does not recognise the error and answers 500
 * `internal_error` (and counts a server error); with it the caller gets 413
 * `payload_too_large` in the shared envelope. Every other error passes through.
 */
function jsonBodyTooLargeAs413(err: unknown, _req: Request, _res: Response, next: NextFunction): void {
  if (!isBodyTooLarge(err)) {
    next(err);
    return;
  }
  next(
    new PayloadTooLargeException({
      code: "payload_too_large",
      message: "The request body is larger than this route accepts.",
    }),
  );
}

/**
 * A body above 100 kB, of undeclared length (chunked), or compressed. A
 * declared `Content-Length` binds the wire bytes (Node's HTTP parser never
 * delivers more), but body-parser inflates gzip / deflate / br and applies the
 * limit to the inflated size, so any non-identity `Content-Encoding` counts as
 * large whatever its length.
 */
function isLargeBody(req: IncomingMessage): boolean {
  const encoding = (req.headers["content-encoding"] ?? "identity").trim().toLowerCase();
  if (encoding !== "" && encoding !== "identity") return true;
  const declared = req.headers["content-length"];
  if (declared === undefined) return req.headers["transfer-encoding"] !== undefined;
  const bytes = Number(declared);
  return !Number.isFinite(bytes) || bytes > DEFAULT_JSON_LIMIT_BYTES;
}

/**
 * Authorizes a `binViewReportSnapshot` caller from its request headers alone,
 * before its body is read (RT-1295). Resolves to admit; rejects with the
 * `HttpException` (401 / 403) the caller gets. It must not read the body.
 */
export type SnapshotCallerAuthorizer = (req: Request, res: Response) => Promise<void>;

/** The concurrency gate for large `binViewReportSnapshot` bodies. */
export interface SnapshotBodyGate {
  (req: Request, res: Response, next: NextFunction): void;
  /** Large snapshot bodies currently admitted (for tests and diagnostics). */
  inFlight(): number;
}

/**
 * For a large snapshot body: first `authorize` the caller from its headers
 * (RT-1295). A refusal goes to the global exception filter (the shared 401 /
 * 403 envelope) with `Connection: close`, so the unread body is dropped with
 * the connection; it never takes a slot.
 *
 * Then admits at most `max` large snapshot bodies at once. A further one is
 * answered 503 `snapshot_busy` with `Retry-After` at once, before any parser
 * reads its body. The 503 is written here, not thrown to the global filter: it
 * is load shedding, not a server fault, so it must not be reported as a 5xx
 * error. An admitted slot is released exactly once when the response finishes
 * or the connection closes: on success, on a parse or validation error, on
 * 413, and on a client abort. A client that aborts while it is being
 * authorized never takes a slot.
 */
function createSnapshotBodyGate(
  authorize: SnapshotCallerAuthorizer,
  max: number = BIN_VIEW_SNAPSHOT_MAX_LARGE_BODIES,
): SnapshotBodyGate {
  let inFlight = 0;
  const gone = (req: Request, res: Response): boolean =>
    req.destroyed || res.destroyed || res.writableEnded || res.headersSent;
  const gate = (req: Request, res: Response, next: NextFunction): void => {
    if (!isLargeLimitConnectorJson(req) || !isLargeBody(req)) {
      next();
      return;
    }
    authorize(req, res).then(
      () => admit(req, res, next),
      (err: unknown) => {
        if (gone(req, res)) return;
        res.setHeader("Connection", "close");
        next(err);
      },
    );
  };
  const admit = (req: Request, res: Response, next: NextFunction): void => {
    // Aborted while being authorized: its "close" has already fired, so a slot
    // taken now would never be released.
    if (gone(req, res)) return;
    // RT-1288: a stock-import report is pre-authenticated but takes no slot. Its
    // body is at most 2 MiB (not 32), and its contract has no 503: a full
    // gate must never refuse it. The same holds for the item setup report (RTV-147, 4 MiB).
    if (isStockImportReportJson(req) || isItemSetupReportJson(req)) {
      next();
      return;
    }
    if (inFlight >= max) {
      const requestId = newId();
      res.setHeader("Retry-After", String(BIN_VIEW_SNAPSHOT_RETRY_AFTER_SECONDS));
      res.setHeader("X-Request-Id", requestId);
      res.setHeader("Connection", "close");
      res.status(503).json(
        errorEnvelope({
          code: "snapshot_busy",
          message: "Too many large snapshot reports are being received. Retry after Retry-After seconds.",
          requestId,
        }),
      );
      return;
    }
    inFlight += 1;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      inFlight -= 1;
    };
    res.once("finish", release);
    res.once("close", release);
    next();
  };
  return Object.assign(gate, { inFlight: () => inFlight });
}

/**
 * For a large `posQuarantineSale` body: `authorize` the caller from its headers
 * first (the RT-1295 rule for a raised limit). A refusal goes to the global
 * exception filter (the shared 401 envelope) with `Connection: close`, so the
 * unread body is dropped with the connection. No concurrency bound (see the
 * header). Any other request, and a body of at most 100 kB, passes untouched:
 * the route's own guard still runs before the handler.
 */
function createQuarantineUploadPreauth(authorize: SnapshotCallerAuthorizer) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!isQuarantineUploadJson(req) || !isLargeBody(req)) {
      next();
      return;
    }
    authorize(req, res).then(
      () => {
        if (req.destroyed || res.destroyed || res.writableEnded || res.headersSent) return;
        next();
      },
      (err: unknown) => {
        if (req.destroyed || res.destroyed || res.writableEnded || res.headersSent) return;
        res.setHeader("Connection", "close");
        next(err);
      },
    );
  };
}

/**
 * Registers the JSON parsers. Call before `app.init()` / `app.listen()`.
 *
 * 0. The pre-authentication and concurrency gate for large
 *    `binViewReportSnapshot` bodies (`authorize`: RT-1295; production passes
 *    `connectorSnapshotCallerAuthorizer`).
 *    The pre-authentication of large `posQuarantineSale` bodies
 *    (`authorizeQuarantineUpload`: RT-1312; production passes
 *    `posDeviceCallerAuthorizer`).
 * 1. The route-scoped 32 MiB parser for `binViewReportSnapshot`, then the
 *    2 MiB parser for `stockImportReportRows` (RT-1288), the 8 MiB parser for
 *    `supplierBalanceSubmitReport` (RTV-42), the 4 MiB parser for `itemSetupSubmitReport` (RTV-147), then the
 *    route-scoped 256 kB parser for `posQuarantineSale`.
 * 2. The default parser (100 kB) for every other route. It must be registered
 *    here: Nest skips its own default JSON parser at init once any
 *    `jsonParser` is registered, and body-parser skips a body that an earlier
 *    parser already read, so the order above holds.
 * 3. `jsonBodyTooLargeAs413`, so a body above any limit gets 413, not 500.
 *
 * Nest still registers its default urlencoded parser at init, unchanged.
 */
export function registerJsonBodyParsers(
  app: NestExpressApplication,
  authorize: SnapshotCallerAuthorizer,
  authorizeQuarantineUpload: SnapshotCallerAuthorizer,
): SnapshotBodyGate {
  const gate = createSnapshotBodyGate(authorize);
  app.use(gate);
  app.use(createQuarantineUploadPreauth(authorizeQuarantineUpload));
  app.useBodyParser("json", {
    limit: BIN_VIEW_SNAPSHOT_JSON_LIMIT_BYTES,
    type: isBinViewSnapshotJson,
  });
  app.useBodyParser("json", {
    limit: STOCK_IMPORT_REPORT_JSON_LIMIT_BYTES,
    type: isStockImportReportJson,
  });
  app.useBodyParser("json", {
    limit: SUPPLIER_BALANCE_REPORT_JSON_LIMIT_BYTES,
    type: isSupplierBalanceReportJson,
  });
  app.useBodyParser("json", {
    limit: ITEM_SETUP_REPORT_JSON_LIMIT_BYTES,
    type: isItemSetupReportJson,
  });
  app.useBodyParser("json", {
    limit: QUARANTINE_UPLOAD_JSON_LIMIT_BYTES,
    type: isQuarantineUploadJson,
  });
  app.useBodyParser("json");
  app.use(jsonBodyTooLargeAs413);
  return gate;
}
