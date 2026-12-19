/**
 * Read-down pricing shadow — RTV-19 (spec 044 §5.1, PR-11).
 *
 * While a tenant is served by `legacy`, hand the rows the read serves (price and currency
 * as legacy resolved them, before the sellable filter) to the Pricing port, and count every
 * row whose Pricing resolution at the same instant is not `equal`. Under `pricing` there is
 * nothing to compare. A retired product is left out: the import and the sweep cover live products only.
 *
 * The comparison runs inside a savepoint on the read's own transaction, so a failure rolls
 * back only the shadow and the read carries on. A failure is counted, never thrown.
 */
import type { PoolClient } from "pg";
import { recordPricingShadowFailure, recordPricingShadowMismatch } from "../read-down/pricing-shadow.metrics";
import type { SellPathPricingPort, ShadowPairClass, ShadowTally } from "./sell-path-pricing.port";

const MISMATCH_CLASSES: readonly Exclude<ShadowPairClass, "equal">[] = [
  "reason_only",
  "import_lag",
  "blocked_exception",
  "unexplained",
];

export interface ShadowSourceRow {
  readonly product_id: string;
  readonly resolved_price: string | null;
  readonly resolved_currency: string | null;
  readonly retired_at: Date | null;
}

export async function shadowSellPathPrices(
  port: SellPathPricingPort,
  client: Pick<PoolClient, "query">,
  tenantId: string,
  storeId: string,
  state: { readonly servedAuthority: "legacy" | "pricing" },
  instant: Date,
  rows: readonly ShadowSourceRow[],
): Promise<void> {
  const live = rows.filter((r) => r.retired_at === null);
  if (state.servedAuthority !== "legacy" || live.length === 0) return;

  let tally: ShadowTally | null;
  try {
    await client.query("SAVEPOINT pricing_shadow");
    try {
      tally = await port.shadowCompare(client, {
        tenantId,
        storeId,
        instant,
        rows: live.map((r) => ({ productId: r.product_id, price: r.resolved_price, currencyCode: r.resolved_currency })),
      });
    } catch (err) {
      await client.query("ROLLBACK TO SAVEPOINT pricing_shadow");
      throw err;
    } finally {
      await client.query("RELEASE SAVEPOINT pricing_shadow");
    }
  } catch {
    // Counted, never thrown: the shadow must not change what the read serves.
    recordPricingShadowFailure();
    return;
  }
  for (const cls of MISMATCH_CLASSES) {
    if (tally !== null && tally[cls] > 0) recordPricingShadowMismatch(cls, tally[cls]);
  }
}
