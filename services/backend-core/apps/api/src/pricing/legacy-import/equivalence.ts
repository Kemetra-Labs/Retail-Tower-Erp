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
 *
 * The wire-amount check (pricing bundle B) sits beside the classes: §5.2 compares at
 * `numeric(19,4)`, but a till is charged the read-down's emitted amount string
 * (`normalizeAmount`, the currency's natural minor precision). The two renderings use different
 * minor-unit maps (the read-down defaults an unlisted currency to 2 digits; the resolver uses the
 * ISO-4217 exponent), so a pair can agree at `numeric(19,4)` while the emitted string drops a
 * significant digit (1.2340 OMR renders `1.23`; legacy leaves such a product out, and `pricing` serves
 * `1.234` since RTV-19 A2, so a cutover would change what the till sells). For an equal priced pair the emitted string must be the
 * same decimal as the resolver amount, in the same currency; a mismatch blocks a cutover exactly
 * like a blocking class.
 */
import type { ShadowPairClass } from "../../catalog";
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

/** The §5.3 classes. One definition, owned by Catalog's sell-path port so the read-down shadow can carry it. */
export type PairClass = ShadowPairClass;

/** A zero count per class. */
export function emptyPairCounts(): Record<PairClass, number> {
  return { equal: 0, reason_only: 0, import_lag: 0, blocked_exception: 0, unexplained: 0 };
}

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

/** A decimal amount string without trailing-zero or leading-zero noise (`8.5000` → `8.5`, `100.00` → `100`), or null when it is not a decimal. */
function canonicalDecimal(amount: string): string | null {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(amount);
  if (match === null) return null;
  const intPart = match[2]!.replace(/^0+(?=\d)/, "");
  const rawFrac = match[3] ?? "";
  let fracEnd = rawFrac.length;
  while (fracEnd > 0 && rawFrac[fracEnd - 1] === "0") fracEnd--;
  const frac = rawFrac.slice(0, fracEnd);
  const body = frac === "" ? intPart : `${intPart}.${frac}`;
  return match[1] === "-" && body !== "0" ? `-${body}` : body;
}

/** The wire-amount verdict of one pair: `not_priced` when either side has no amount to emit or resolve. */
type WireAmountCheck = "not_priced" | "agrees" | "mismatch";

/**
 * The wire-amount check of one pair. `emittedAmount` is the legacy value at the read-down's legacy
 * precision (`normalizeAmount` of the legacy price in its currency; the sweep renders it,
 * this file stays pure). A priced pair agrees only when the emitted string is the same decimal as
 * the resolver amount and the currencies match.
 */
export function checkWireAmount(legacy: LegacyValue, emittedAmount: string, pricing: PriceResolution): WireAmountCheck {
  if (legacy.status !== "priced" || pricing.status !== "priced") return "not_priced";
  if (legacy.currencyCode !== pricing.currencyCode) return "mismatch";
  const emitted = canonicalDecimal(emittedAmount);
  return emitted !== null && emitted === canonicalDecimal(pricing.price) ? "agrees" : "mismatch";
}

/** The classes that block a cutover (spec 044 §5.3 "Allowed at cutover"; MC-7 step 3). */
export const BLOCKS_CUTOVER: ReadonlySet<PairClass> = new Set(["import_lag", "blocked_exception", "unexplained"]);

/** The classes that must be zero on every nightly sweep of the shadow window (§5.3, MC-7 step 2). */
export const BLOCKS_SHADOW_WINDOW: ReadonlySet<PairClass> = new Set(["unexplained"]);
