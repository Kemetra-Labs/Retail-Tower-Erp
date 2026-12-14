/**
 * AnthropicModelProvider — RT-1821 (W8/RT-1640 L-5, the RT-657 vendor adapter). Translates a
 * `ModelRequest` into one Anthropic Messages API call and maps the answer back into a `ModelResult`.
 *
 * NOT WIRED. No module binds it, no route allowlists it, and no key exists: `AiModule` still binds
 * `DisabledModelProvider` with an empty allowlist (0 calls). Wiring, the key, the budget (E-1) and
 * the data terms (E-3) are owner decisions; see RT-1640.
 *
 * Owner decision K-3: the platform's built-in `fetch`, no vendor SDK (a dependency is a gated
 * change). The wire format follows the official Messages API docs, version `2026-10-21`:
 * POST /v1/messages with `x-api-key`, `anthropic-version`, `output_config.format` (`json_schema`)
 * for structured outputs, `output_config.effort`, `thinking: {type: "disabled"}` (accepted at
 * effort high or below), no sampling parameters (a 400 on that version) and no prefill.
 *
 * Hardening:
 *   - one attempt, never a retry (the port contract); an expected provider condition is RETURNED;
 *   - a fixed host, `redirect: "error"`, and the key read from an injected supplier per call: it is
 *     never stored, logged, put in an error or returned;
 *   - no call for an aborted signal, an oversized input (`preCallResult`), a missing key, a route of
 *     another provider, a route that is not synthetic-only, a route without
 *     `structured_output_native`, or an output schema the adapter does not hold;
 *   - the adapter's own deadline (`route.timeoutMs`) on top of the Gateway's signal;
 *   - a response body is read up to a byte cap; a larger one is a provider fault;
 *   - an error body is never echoed: a programmer-error throw names the status, the error type and
 *     the request id only.
 *
 * The output is parsed but NOT validated here: the Gateway's Zod check is authoritative. Text that
 * is not JSON is returned as a string, which that check refuses (`output_invalid`).
 */
import { preCallResult } from "../pre-call-checks";
import type {
  ModelProviderPort,
  ModelRequest,
  ModelResult,
  ModelUsage,
} from "../../ports/model-provider.port";

const ANTHROPIC_PROVIDER_KEY = "anthropic";
/** The only host this adapter talks to. Not configurable. */
export const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_API_VERSION = "2026-10-21";
/** A classification needs little reasoning; `disabled` thinking is accepted at this effort. */
const ANTHROPIC_EFFORT = "low";
const DEFAULT_MAX_RESPONSE_BYTES = 256 * 1024;
/** Visible ASCII only: anything else cannot be sent as a header value. */
const HEADER_SAFE_KEY = /^[\x21-\x7e]{1,512}$/;
/** A provider-supplied token is echoed in a programmer error only when it has this shape. */
const SAFE_TOKEN = /^[a-z_]{1,64}$/;

/** A JSON Schema document as plain data. */
export type JsonSchemaDocument = { readonly [key: string]: unknown };

/** The subset of `fetch` the adapter uses; injected in tests, the platform `fetch` otherwise. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface AnthropicModelProviderOptions {
  /** Read once per call. Undefined or empty: `unavailable/auth`, no call. */
  readonly apiKey: () => string | undefined;
  /** The output schemas this adapter may send, by `outputSchemaId`. Anything else: no call. */
  readonly outputSchemas: Readonly<Record<string, JsonSchemaDocument>>;
  readonly fetch?: FetchLike;
  readonly maxResponseBytes?: number;
}

/** A sanitized programmer error: status, error type and request id only, never a body or the key. */
class AnthropicAdapterError extends Error {
  constructor(what: string, requestId: string | undefined) {
    super(`anthropic adapter: ${what}${requestId === undefined ? "" : ` (request ${requestId})`}`);
    this.name = "AnthropicAdapterError";
  }
}

class BodyTooLarge extends Error {}

type ApiBody = { readonly [key: string]: unknown };

export class AnthropicModelProvider implements ModelProviderPort {
  readonly providerKey = ANTHROPIC_PROVIDER_KEY;
  private readonly fetchImpl: FetchLike;
  private readonly maxResponseBytes: number;

  constructor(private readonly options: AnthropicModelProviderOptions) {
    this.fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    // A NaN, zero or negative cap would silently disable the cap or refuse every answer.
    if (!Number.isSafeInteger(this.maxResponseBytes) || this.maxResponseBytes <= 0) {
      throw new AnthropicAdapterError("maxResponseBytes must be a positive integer", undefined);
    }
  }

  async generate(request: ModelRequest, signal: AbortSignal): Promise<ModelResult> {
    if (request.route.providerKey !== ANTHROPIC_PROVIDER_KEY) {
      throw new AnthropicAdapterError(`route "${request.route.routeKey}" belongs to another provider`, undefined);
    }
    const rejected = preCallResult(request, signal);
    if (rejected !== null) return rejected;
    const schema = this.options.outputSchemas[request.outputSchemaId];
    if (!request.route.syntheticOnly || !request.route.capabilities.has("structured_output_native") || schema === undefined) {
      return { kind: "rejected_input", cause: "unsupported_capability" };
    }
    const key = this.options.apiKey();
    // A key that is not a header-safe token can never authenticate: auth, not a network fault.
    if (key === undefined || !HEADER_SAFE_KEY.test(key)) return { kind: "unavailable", cause: "auth" };
    return this.call(request, schema, key, signal);
  }

  private async call(request: ModelRequest, schema: JsonSchemaDocument, key: string, signal: AbortSignal): Promise<ModelResult> {
    // Built before the call: a body that cannot be serialized is a programmer error, never `network`.
    const body = JSON.stringify(requestBody(request, schema));
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(request.route.timeoutMs)]);
    let response: Response;
    try {
      response = await this.fetchImpl(ANTHROPIC_MESSAGES_URL, {
        method: "POST",
        redirect: "error",
        signal: deadline,
        headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": ANTHROPIC_API_VERSION },
        body,
      });
    } catch {
      return { kind: "unavailable", cause: deadline.aborted ? "timeout" : "network" };
    }
    const requestId = safeRequestId(response.headers.get("request-id"));
    let text: string;
    try {
      text = await readCapped(response, this.maxResponseBytes);
    } catch (error) {
      // An error status keeps its own cause even when its body is too large to read.
      if (error instanceof BodyTooLarge) return response.ok ? { kind: "unavailable", cause: "provider_5xx" } : errorResult(response.status, "", requestId);
      return { kind: "unavailable", cause: deadline.aborted ? "timeout" : "network" };
    }
    if (!response.ok) return errorResult(response.status, text, requestId);
    return messageResult(parseJson(text), requestId);
  }
}

/** The Messages API body: the repo-owned system prompt, the evidence pack as data, the schema. */
function requestBody(request: ModelRequest, schema: JsonSchemaDocument): ApiBody {
  return {
    model: request.route.modelId,
    max_tokens: request.route.maxOutputTokens,
    system: request.system,
    messages: [{ role: "user", content: JSON.stringify({ evidence: request.evidencePack.items }) }],
    thinking: { type: "disabled" },
    output_config: { effort: ANTHROPIC_EFFORT, format: { type: "json_schema", schema } },
  };
}

async function readCapped(response: Response, maxBytes: number): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new BodyTooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The provider's request id, kept only when it is a short opaque token. */
function safeRequestId(value: string | null): string | undefined {
  return value !== null && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

const isRecord = (value: unknown): value is ApiBody => typeof value === "object" && value !== null && !Array.isArray(value);

function errorType(text: string): string {
  const body = parseJson(text);
  const error = isRecord(body) && isRecord(body["error"]) ? body["error"]["type"] : undefined;
  return typeof error === "string" && SAFE_TOKEN.test(error) ? error : "unknown_error";
}

/**
 * HTTP status → port result. Statuses that mean a wrong request are programmer errors. A 504
 * (`timeout_error`) is the provider's own fault, so it is `provider_5xx`; `timeout` is kept for our
 * deadline and the Gateway's signal (and a 408 from an intermediary).
 */
function errorResult(status: number, text: string, requestId: string | undefined): ModelResult {
  if (status === 401 || status === 402 || status === 403) return { kind: "unavailable", cause: "auth" };
  if (status === 408) return { kind: "unavailable", cause: "timeout" };
  if (status === 413) return { kind: "rejected_input", cause: "context_too_large" };
  if (status === 429) return { kind: "unavailable", cause: "rate_limited" };
  if (status >= 500) return { kind: "unavailable", cause: "provider_5xx" };
  throw new AnthropicAdapterError(`HTTP ${status} ${errorType(text)}`, requestId);
}

function usageOf(body: ApiBody): ModelUsage {
  const usage = isRecord(body["usage"]) ? body["usage"] : {};
  const count = (key: string): number | undefined => {
    const value = usage[key];
    return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
  };
  const inputTokens = count("input_tokens");
  const outputTokens = count("output_tokens");
  const cachedInputTokens = count("cache_read_input_tokens");
  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
    reported: inputTokens !== undefined && outputTokens !== undefined,
  };
}

/** The concatenated `text` blocks; `thinking` and any other block type are skipped. */
function textOf(body: ApiBody): string {
  const content = Array.isArray(body["content"]) ? body["content"] : [];
  return content
    .filter((block): block is ApiBody => isRecord(block) && block["type"] === "text" && typeof block["text"] === "string")
    .map((block) => block["text"] as string)
    .join("");
}

/** A 2xx message → port result, by `stop_reason` (checked before the content is read). */
function messageResult(body: unknown, requestId: string | undefined): ModelResult {
  if (!isRecord(body)) throw new AnthropicAdapterError("a 2xx response that is not a JSON object", requestId);
  const usage = usageOf(body);
  const stop = body["stop_reason"];
  if (stop === "refusal") return { kind: "refused", reason: "provider_refusal", usage };
  // Both end the output early: never a partial answer.
  if (stop === "max_tokens" || stop === "model_context_window_exceeded") return { kind: "truncated", usage };
  if (stop !== "end_turn" && stop !== "stop_sequence") {
    const shown = typeof stop === "string" && SAFE_TOKEN.test(stop) ? stop : typeof stop;
    throw new AnthropicAdapterError(`unexpected stop_reason ${shown}`, requestId);
  }
  const text = textOf(body);
  const parsed = parseJson(text);
  return {
    kind: "ok",
    rawOutput: parsed === undefined ? text : parsed,
    usage,
    ...(requestId === undefined ? {} : { providerRequestId: requestId }),
  };
}
