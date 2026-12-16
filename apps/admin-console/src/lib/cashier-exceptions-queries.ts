/**
 * RT-1838 data layer: typed wrapper over the generated `apiClient` for the one Console read of the
 * Backend-Core cashier exception summary (RT-1837 contract `console-cashier-exceptions.openapi.yaml`,
 * 1.0.0-draft):
 *
 *   - `consoleGetCashierExceptionSummary`: per store × operator, the exception counts, each rate
 *     with its numerator and denominator, and each store's median of every rate, over an inclusive
 *     business-date range of at most 92 days, ordered by store then user id, keyset paged.
 *
 * Boundary: ONE read-only op is wrapped; no UI lives here. Every figure is the server's: nothing
 * here sorts, ranks, scores or computes a rate (the contract forbids ranking people). Same
 * `{ status, data?, error?, retryAfter? }` shape as the inventory wrappers, so the shared keyset
 * paging plumbing types the errors. No hand-rolled fetch.
 */
import { apiClient } from "@/generated/client";
import type { CashierExceptionsSchema } from "@/generated/schema";
import { resultOf } from "@/lib/api-result";
import type { ApiResult } from "@/lib/backend-envelope";

type Schemas = CashierExceptionsSchema.components["schemas"];

// --- Generated projections (no hand-typed shapes) -----------------------------

export type CashierExceptionSummary = Schemas["CashierExceptionSummary"];
export type OperatorExceptions = Schemas["OperatorExceptions"];
export type ExceptionRate = Schemas["ExceptionRate"];
type StorePeerReference = Schemas["StorePeerReference"];
export type StoreMedian = Schemas["StoreMedian"];
export type CashierExceptionGap = CashierExceptionSummary["gaps"][number];
export type CashierExceptionsQuery =
  CashierExceptionsSchema.operations["consoleGetCashierExceptionSummary"]["parameters"]["query"];

/** GET /api/v1/cashier-exceptions/summary: any refusal of role or store is the non-disclosing 404. */
export async function consoleGetCashierExceptionSummary(
  query: CashierExceptionsQuery,
): Promise<ApiResult<CashierExceptionSummary>> {
  // A 429 carries its wait for the shared banner (RT-621 classifier, through `resultOf`).
  return resultOf(await apiClient.GET("/api/v1/cashier-exceptions/summary", { params: { query } }));
}

// --- Page shape for the shared keyset plumbing --------------------------------

/** What a page says about every row on it: when it was read, the floor and the stated gaps. */
export type CashierPageFacts = Pick<
  CashierExceptionSummary,
  "scope" | "from" | "to" | "asOf" | "completeness" | "sampleFloor" | "gaps"
>;

/** One operator row with its store's peer reference (from the same page) and the page's facts. */
export interface CashierEntry {
  row: OperatorExceptions;
  peer: StorePeerReference | undefined;
  page: CashierPageFacts;
}

export interface CashierEntryPage {
  items: CashierEntry[];
  nextCursor: string | null;
}

const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** A served page as the `{ items, nextCursor }` the keyset read follows; errors pass through. */
export function toCashierPage(
  res: ApiResult<CashierExceptionSummary>,
): ApiResult<CashierEntryPage> {
  const summary = res.data;
  if (!summary) return { ...res, data: undefined };
  const { operators, stores, nextCursor } = summary;
  const { scope, from, to, asOf, completeness, sampleFloor, gaps } = summary;
  const page: CashierPageFacts = { scope, from, to, asOf, completeness, sampleFloor, gaps };
  const items = operators.map((row) => ({
    row,
    peer: stores.find((s) => sameId(s.storeRef, row.storeRef)),
    page,
  }));
  return { ...res, data: { items, nextCursor } };
}
