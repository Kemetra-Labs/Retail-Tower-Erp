/**
 * Await a generated-client call and give it the
 * `{ status, data?, error?, retryAfter? }` shape the Console query wrappers
 * share (`tracked-selling-queries.ts`, `vat-setting-queries.ts`).
 */
import { classifyRateLimit } from "@/lib/rate-limit";

export async function settled<D, E>(call: Promise<{ data?: D; error?: E; response: Response }>) {
  const { data, error, response } = await call;
  const status = response.status;
  const retryAfter = response.headers.get("Retry-After");
  return {
    status,
    data,
    error,
    retryAfter: classifyRateLimit({ status, retryAfter })?.retryAfterSeconds,
  };
}
