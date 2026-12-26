/**
 * RT-1704 data layer: typed wrappers over the generated `apiClient` for the
 * tenant's books cutover (`console-books-cutover.openapi.yaml` 1.6.0-draft):
 *
 *   - `consoleGetBooksCutover`: the cutover status, the latest batch (its
 *     concurrency token), each store's opening stock status and the number of
 *     sales captured before the cutover date. Roles owner / tenant_admin;
 *     anyone else, and every tenant outside the deployment's lab allowlist,
 *     gets the non-disclosing 404.
 *   - `consoleGetOlderPurchases` (RTV-127): what is still open on the purchases
 *     from before the books start. Roles owner / tenant_admin.
 *   - `consoleSubmitBooksCutoverBatch`: owner only (a tenant_admin gets
 *     403 `owner_required`). `x-idempotency: required`, so it takes the key.
 *   - `consoleOfferOpeningPartsAgain` (RTV-92): owner only, every refused part
 *     of the latest batch at once. `x-idempotency: required`.
 *
 * Every rule (the balance, the mappings, the Connector's readiness, the
 * posting order) stays in Backend-Core. Same `{ status, data?, error?,
 * retryAfter? }` shape as `vat-setting-queries.ts`. No hand-rolled fetch.
 */
import { apiClient } from "@/generated/client";
import type { BooksCutoverSchema } from "@/generated/schema";
import { settled } from "@/lib/settled";

type Schemas = BooksCutoverSchema.components["schemas"];

export type BooksCutover = Schemas["BooksCutover"];
export type BooksCutoverStatus = Schemas["BooksCutoverStatus"];
export type BooksCutoverRecovery = Schemas["BooksCutoverRecovery"];
export type UnsettledOpeningDocument = Schemas["UnsettledOpeningDocument"];
export type OpeningPostedPartDetails = Schemas["OpeningPostedPartDetails"];
export type BooksOpeningWait = Schemas["BooksOpeningWait"];
export type TransferOnTheWay = Schemas["TransferOnTheWay"];
export type OpeningUnmetCode = Schemas["OpeningUnmetCode"];
export type OpeningPreconditionDetails = Schemas["OpeningPreconditionDetails"];
export type SubmitBooksCutoverBody = Schemas["SubmitBooksCutoverBatchRequest"];
export type OlderPurchases = Schemas["OlderPurchases"];
export type OlderPurchaseProblem = NonNullable<OpeningPreconditionDetails["olderInvoices"]>[number];

/** GET /api/v1/tenants/{tenant_id}/books-cutover (owner / tenant_admin). */
export async function consoleGetBooksCutover(tenantId: string) {
  return settled(
    apiClient.GET("/api/v1/tenants/{tenant_id}/books-cutover", {
      params: { path: { tenant_id: tenantId } },
    }),
  );
}

/** GET /api/v1/tenants/{tenant_id}/books-cutover/older-purchases (owner / tenant_admin). */
export async function consoleGetOlderPurchases(tenantId: string) {
  return settled(
    apiClient.GET("/api/v1/tenants/{tenant_id}/books-cutover/older-purchases", {
      params: { path: { tenant_id: tenantId } },
    }),
  );
}

/** POST /api/v1/tenants/{tenant_id}/books-cutover/batches (owner only). `x-idempotency: required`. */
export async function consoleSubmitBooksCutoverBatch(
  tenantId: string,
  body: SubmitBooksCutoverBody,
  idempotencyKey: string,
) {
  return settled(
    apiClient.POST("/api/v1/tenants/{tenant_id}/books-cutover/batches", {
      params: { path: { tenant_id: tenantId }, header: { "Idempotency-Key": idempotencyKey } },
      body,
    }),
  );
}

/** POST /api/v1/tenants/{tenant_id}/books-cutover/parts/offer-again (owner only). `x-idempotency: required`. */
export async function consoleOfferOpeningPartsAgain(
  tenantId: string,
  expectedBatchId: string,
  idempotencyKey: string,
) {
  return settled(
    apiClient.POST("/api/v1/tenants/{tenant_id}/books-cutover/parts/offer-again", {
      params: { path: { tenant_id: tenantId }, header: { "Idempotency-Key": idempotencyKey } },
      body: { expectedBatchId },
    }),
  );
}
