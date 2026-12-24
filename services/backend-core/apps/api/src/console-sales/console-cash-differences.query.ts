/**
 * RTV-144 — the query of `consoleGetCashDifferences`: the range rule of the cashier exception summary
 * (required, inclusive, at most 92 days) and an optional store. An unknown key is a 400.
 */
import { z } from "zod";

import { refineExceptionRange, StoreRefSchema } from "./console-cashier-exceptions.query";
import { BusinessDateSchema } from "./console-sales.query";

export const CashDifferencesQuerySchema = z
  .object({ from: BusinessDateSchema, to: BusinessDateSchema, store_id: StoreRefSchema.optional() })
  .strict()
  .superRefine(refineExceptionRange);

export type CashDifferencesQuery = z.infer<typeof CashDifferencesQuerySchema>;
