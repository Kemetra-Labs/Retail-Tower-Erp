import { classifyRateLimit } from "@/lib/rate-limit";

/** What the ERPNext mapping and item setup wrappers return. `retryAfter`: a 429's wait in seconds. */
export interface MappingResult<P> {
  status: number;
  data?: P;
  error?: unknown;
  retryAfter?: number;
}

export function withRetryAfter<P>(
  status: number,
  data: P | undefined,
  error: unknown,
  res: Response,
) {
  const result: MappingResult<P> = { status, data, error };
  // The shared RT-621 classifier: 429 only, 30 s fallback, clamped to [1, 3600].
  const wait = classifyRateLimit({
    status,
    retryAfter: res.headers.get("Retry-After"),
  })?.retryAfterSeconds;
  if (wait !== undefined) result.retryAfter = wait;
  return result;
}
