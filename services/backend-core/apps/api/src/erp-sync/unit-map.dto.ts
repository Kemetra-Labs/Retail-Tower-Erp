/**
 * The Connector's unit list as it arrives on a stock report (`UnitMapEntry`,
 * `stock-view.yaml` 1.6.0-draft and `stock-import.yaml` 1.2.0-draft; RTV-108).
 * One entry per Retail Tower unit; several units may name the same ERPNext UOM.
 */
import { z } from "zod";

import { boundedArray } from "../common/bounded-array";

/** Entries a report may carry (the contract's `maxItems`). */
export const UNIT_MAP_MAX_ENTRIES = 500;

const UnitMapEntrySchema = z
  .object({
    retailUnit: z.string().min(1).max(140),
    erpnextUom: z.string().min(1).max(140),
  })
  .strict();

export const UnitMapSchema = boundedArray(UNIT_MAP_MAX_ENTRIES, z.array(UnitMapEntrySchema)).superRefine(
  (entries, ctx) => {
    if (new Set(entries.map((e) => e.retailUnit)).size !== entries.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "a retailUnit is listed at most once" });
    }
  },
);
