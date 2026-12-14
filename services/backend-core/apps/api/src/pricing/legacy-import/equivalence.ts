/**
 * RT-1485 PR-11 core / PR-V1 — the pure legacy-vs-Pricing equivalence check (spec 044 §5.1–§5.3).
 * No I/O: the sweep (`equivalence-sweep.ts`) loads the legacy rows and resolves Pricing, this file
 * decides, per compared pair, whether the two agree and, when they do not, which §5.3 class explains
 * the difference.
 *
 * §5.2 equivalence, legacy (the `COALESCE` of the live override and the product price, before the
 * sellable filter) against the resolver at `(now, head revision)`:
 *
 *   | legacy                          | Pricing                                       | equivalent |
 *   |---------------------------------|-----------------------------------------------|------------|
 *   | priced `p`, currency `c`        | priced, same decimal at `numeric(19,4)`, `c`  | yes        |
 *   | unpriced                        | `unpriced(no_price)`                          | yes        |
 *   | priced but not representable    | `unpriced(not_representable | no_price)`      | yes: `reason_only` |
 *   | anything                        | `error(…)`                                    | never      |
 *
 * §5.3 classes of a pair that is not plainly equal, in this order:
 *   - `unexplained` for every resolver error (never equivalent, never explained by lag);
 *   - `import_lag` when a change-log row above the last import watermark names the pair's product
 *     (tenant-wide or at this Store) and the two differ: legacy moved after the import;
 *   - `blocked_exception` when the legacy value served is a §4.4 exception (zero or not
 *     representable; `foreign_currency` cannot occur once the import accepted the tenant), whatever
 *     Pricing answers: §4.4 makes every exception a cutover blocker until fixed on the legacy side;
 *   - `unexplained` for any other difference.
 *
 * `reason_only` (§5.2 row 3, "priced, but not representable") is kept in the class set so the report
 * and the metric carry the spec's classes, but it is never produced: every row-3 value is also a §4.4
 * `not_representable` exception, and §4.4 ("every exception is a cutover blocker") is the stricter
 * rule. The overlap is recorded as a spec question for the owner.
 */
import type { PriceResolution } from "../resolution/types";
import { classify, type ExceptionClass } from "./legacy-import-plan";

/** What legacy serves for a pair, before the sellable filter. */
export type LegacyValue =
  | { readonly status: "unpriced" }
  | {
      readonly status: "priced";
      /** As stored, `numeric(19,4)` text. */
      readonly price: string;
      readonly currencyCode: string;
      /** The legacy row that supplied it. */
      readonly source: "override" | "product";
    };

export type PairClass = "equal" | "reason_only" | "import_lag" | "blocked_exception" | "unexplained";

/** The §4.4 exception class of a legacy value (the import's own classifier), or null. */
export function exceptionOf(v: LegacyValue): ExceptionClass | null {
  if (v.status !== "priced") return null;
  const c = classify(v.price, v.currencyCode);
  return "cls" in c ? c.cls : null;
}

/** §5.2 rows 1, 2 and 4 for a legacy value that is not an exception. */
function agrees(legacy: LegacyValue, pricing: PriceResolution): boolean {
  if (legacy.status === "unpriced") return pricing.status === "unpriced" && pricing.reason === "no_price";
  const c = classify(legacy.price, legacy.currencyCode);
  return "price" in c && pricing.status === "priced" && pricing.price === c.price && pricing.currencyCode === legacy.currencyCode;
}

/** The §5.3 class of one compared pair. `lagging`: a change-log row above the watermark names it. */
export function classifyPair(legacy: LegacyValue, pricing: PriceResolution, lagging: boolean): PairClass {
  if (pricing.status === "error") return "unexplained";
  const exception = exceptionOf(legacy);
  const equal = exception === null && agrees(legacy, pricing);
  if (equal) return "equal";
  if (lagging && (exception === null || pricing.status === "priced")) return "import_lag";
  return exception === null ? "unexplained" : "blocked_exception";
}

/** The classes that block a cutover (spec 044 §5.3 "Allowed at cutover"; MC-7 step 3). */
export const BLOCKS_CUTOVER: ReadonlySet<PairClass> = new Set(["import_lag", "blocked_exception", "unexplained"]);

/** The classes that must be zero on every nightly sweep of the shadow window (§5.3, MC-7 step 2). */
export const BLOCKS_SHADOW_WINDOW: ReadonlySet<PairClass> = new Set(["unexplained"]);
