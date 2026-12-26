import {
  ArgumentsHost,
  Catch,
  type ExecutionContext,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from "@nestjs/common";
import { ErrorCodes, errorEnvelope, newId } from "@data-pulse-2/shared";
import type { Request, Response } from "express";
import { ZodError } from "zod";

import {
  recordHttp4xxError,
  recordHttp5xxError,
  recordValidationFailure,
} from "../observability/metrics/api.metrics";
import { captureServerError } from "../observability/sentry/sentry";
import { isPostgresInputError } from "./postgres-input-error";
import { routeTemplate } from "./route-template";

/**
 * Map HTTP status codes to canonical error codes used in the envelope.
 * Anything not listed becomes `internal_error`.
 */
function statusToCode(status: number): string {
  switch (status) {
    case HttpStatus.BAD_REQUEST:
      return ErrorCodes.VALIDATION;
    case HttpStatus.UNAUTHORIZED:
      return ErrorCodes.UNAUTHORIZED;
    case HttpStatus.FORBIDDEN:
      return ErrorCodes.FORBIDDEN;
    case HttpStatus.NOT_FOUND:
      return ErrorCodes.NOT_FOUND;
    case HttpStatus.CONFLICT:
      return ErrorCodes.CONFLICT;
    case HttpStatus.TOO_MANY_REQUESTS:
      return ErrorCodes.RATE_LIMITED;
    default:
      return ErrorCodes.INTERNAL;
  }
}

/**
 * The fields a payload carries into `error` for ONE code only; any other code, or any other value, drops them.
 *
 *   - RT-1505: `import_batch_open` names the open batch (`catalog-import.yaml` `UploadConflictError`:
 *     `error.openBatchId`).
 *   - RT-1619 (D5): the `refused` 403 of the cashier-admissions contract names the closed-set reason
 *     `authorization_revoked` in `error.admission_ended`.
 *   - RT-1700: the 401 `ai_session_invalid` of the cashier AI session contract names `error.ai_session_state`
 *     (`expired` or `ended`).
 */
function fieldsForCode(
  code: string | undefined,
  r: Record<string, unknown>,
): {
  openBatch: { openBatchId?: string };
  admissionEnded: { admissionEnded?: string };
  aiSessionState: { aiSessionState?: string };
} {
  const batchId = r["openBatchId"];
  const aiState = r["ai_session_state"];
  return {
    openBatch: code === "import_batch_open" && typeof batchId === "string" ? { openBatchId: batchId } : {},
    admissionEnded:
      code === "refused" && r["admission_ended"] === "authorization_revoked" ? { admissionEnded: "authorization_revoked" } : {},
    aiSessionState:
      code === "ai_session_invalid" && (aiState === "expired" || aiState === "ended") ? { aiSessionState: aiState } : {},
  };
}

/**
 * Pull usable envelope fields (code, message, details) from an
 * HttpException's response payload. Nest stores the response as either
 * a string or an object. When callers supply a structured object —
 *
 *   throw new ConflictException({ code: "alias_conflict", message: "..." })
 *
 * — the `code` field is the contract-of-record fine-grained code that
 * MUST surface in the response envelope (Constitution §IV). When the
 * response payload does not supply a `code`, the caller falls back to
 * the canonical status-derived code via `statusToCode`.
 */
function extractEnvelopeFields(
  exception: HttpException,
  fallback: string,
): {
  code: string | undefined;
  message: string;
  details?: unknown;
  conflicts?: unknown[];
  blockingRevisionNos?: unknown[];
  openBatchId?: string;
  admissionEnded?: string;
  aiSessionState?: string;
} {
  const response = exception.getResponse();
  if (typeof response === "string") {
    return { code: undefined, message: response };
  }
  if (response && typeof response === "object") {
    const r = response as Record<string, unknown>;
    const code =
      typeof r["code"] === "string" ? (r["code"] as string) : undefined;
    const msg = r["message"];
    // RT-1337: `offer_conflict` lists the conflicting offers beside `code` and `message`
    // (`offers.openapi.yaml` `OfferError.error.conflicts`).
    const conflicts = Array.isArray(r["conflicts"]) ? { conflicts: r["conflicts"] as unknown[] } : {};
    // RT-1484 PR-6: `rollback_blocked` lists the blocking revisions beside the envelope
    // (`price-change-sets.yaml` `RollbackBlocked.blockingRevisionNos`, a top-level key). Like
    // `conflicts`, `blockingRevisionNos` is a SHARED passthrough key: any HttpException payload
    // that carries it as an array gets it at the envelope's top level, so no other payload may use
    // the name for something else.
    const blocking = Array.isArray(r["blockingRevisionNos"]) ? { blockingRevisionNos: r["blockingRevisionNos"] as unknown[] } : {};
    const { openBatch, admissionEnded, aiSessionState } = fieldsForCode(code, r);
    if (typeof msg === "string") {
      return {
        code,
        message: msg,
        details: r["details"],
        ...conflicts,
        ...blocking,
        ...openBatch,
        ...admissionEnded,
        ...aiSessionState,
      };
    }
    if (Array.isArray(msg)) {
      return {
        code,
        message: msg.length > 0 ? String(msg[0]) : fallback,
        details: msg.length > 1 ? msg : r["details"],
      };
    }
    return { code, message: fallback, details: r["details"] };
  }
  return { code: undefined, message: fallback };
}

/**
 * What one 400 response repeats back: this many issues (or entries of any list inside one), and this much of any
 * string. A caller fixes these and sends again.
 */
const MAX_VALIDATION_DETAILS = 100;
const MAX_DETAIL_TEXT = 500;

function boundedDetail(value: unknown): unknown {
  if (typeof value === "string") return value.slice(0, MAX_DETAIL_TEXT);
  if (Array.isArray(value)) return value.slice(0, MAX_VALIDATION_DETAILS).map(boundedDetail);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, boundedDetail(entry)]));
}

/**
 * Global exception filter — formats every uncaught error into the uniform
 * `{ error: { code, message, request_id, details? } }` envelope.
 *
 * 403 and 404 share the envelope shape per FR-ISO-4. The decision of
 * which status to return for cross-tenant access lives in the future
 * tenant-context guard, not in this filter.
 */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request & { requestId?: string }>();
    const response = http.getResponse<Response>();
    // Post-response race: IdempotencyInterceptor (and similar) can emit a
    // response via tap.next before an async throw reaches this filter.
    // Attempting res.json() on an already-committed response raises
    // ERR_HTTP_HEADERS_SENT and falsely increments http_error_5xx_total.
    if (response.headersSent) {
      return;
    }
    const requestId = request.requestId ?? newId();
    // In an HTTP transport, the host Nest passes here is structurally an
    // ExecutionContext, but at the exception-filter boundary
    // `getClass`/`getHandler` are often undefined (the handler that
    // threw has already unwound). `routeTemplate` reads Nest Reflect
    // metadata first and falls back to Express's `request.route.path` —
    // the matched-route template Express attaches when routing succeeds
    // (identical fallback to `idempotency.interceptor.ts`). Genuine
    // unmatched 404s yield "unknown", which is a bounded label value.
    const execCtx = host as ExecutionContext;
    const route = routeTemplate(execCtx, request);

    if (exception instanceof ZodError) {
      recordValidationFailure({ route });
      recordHttp4xxError({ route, status: "400" });
      const envelope = errorEnvelope({
        code: ErrorCodes.VALIDATION,
        message: "Request validation failed",
        requestId,
        details: boundedDetail(exception.issues),
      });
      response.status(HttpStatus.BAD_REQUEST).json(envelope);
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const {
        code: userCode,
        message,
        details,
        conflicts,
        blockingRevisionNos,
        openBatchId,
        admissionEnded,
        aiSessionState,
      } = extractEnvelopeFields(exception, statusDefaultMessage(status));
      // Honor user-supplied fine-grained code (e.g., "alias_conflict") when
      // present; fall back to the canonical status-derived code otherwise.
      // Constitution §IV: OpenAPI contract-of-record specifies fine-grained
      // codes; the filter must surface them rather than overwriting with
      // statusToCode (silently discarding contract-of-record).
      const code = userCode ?? statusToCode(status);
      if (status >= 500) {
        recordHttp5xxError({ route, status: String(status) });
        captureServerError(exception, requestId);
      } else if (status >= 400) {
        recordHttp4xxError({ route, status: String(status) });
      }
      const envelope = errorEnvelope({
        code,
        message,
        requestId,
        ...(details !== undefined ? { details } : {}),
      });
      if (conflicts !== undefined) (envelope.error as unknown as Record<string, unknown>)["conflicts"] = conflicts;
      if (openBatchId !== undefined) (envelope.error as unknown as Record<string, unknown>)["openBatchId"] = openBatchId;
      if (admissionEnded !== undefined) (envelope.error as unknown as Record<string, unknown>)["admission_ended"] = admissionEnded;
      if (aiSessionState !== undefined) (envelope.error as unknown as Record<string, unknown>)["ai_session_state"] = aiSessionState;
      response.status(status).json(blockingRevisionNos === undefined ? envelope : { ...envelope, blockingRevisionNos });
      return;
    }

    if (isPostgresInputError(exception)) {
      recordValidationFailure({ route });
      recordHttp4xxError({ route, status: "400" });
      const envelope = errorEnvelope({
        code: ErrorCodes.VALIDATION,
        message: "Request validation failed",
        requestId,
      });
      response.status(HttpStatus.BAD_REQUEST).json(envelope);
      return;
    }

    // Unhandled — never leak internals to the client.
    // exception.message must not be copied into the response body.
    recordHttp5xxError({ route, status: "500" });
    captureServerError(exception, requestId);
    const envelope = errorEnvelope({
      code: ErrorCodes.INTERNAL,
      message: "Internal Server Error",
      requestId,
    });
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json(envelope);
  }
}

function statusDefaultMessage(status: number): string {
  switch (status) {
    case HttpStatus.BAD_REQUEST:
      return "Bad Request";
    case HttpStatus.UNAUTHORIZED:
      return "Unauthorized";
    case HttpStatus.FORBIDDEN:
      return "Forbidden";
    case HttpStatus.NOT_FOUND:
      return "Not Found";
    case HttpStatus.CONFLICT:
      return "Conflict";
    case HttpStatus.TOO_MANY_REQUESTS:
      return "Too Many Requests";
    default:
      return "Internal Server Error";
  }
}
