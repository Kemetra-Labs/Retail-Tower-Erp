/**
 * Pricing bundle B (spec 044 §6.1) — Pricing's implementation of the sell-path ports Catalog and
 * Offers declare (`catalog/store-resolution/sell-path-pricing.port.ts`,
 * `offers/offer-pack-pricing-currency.port.ts`; inverted ports, RT-1525, because Pricing already
 * imports Catalog and Catalog already imports Offers, so neither may import Pricing).
 *
 * `readState` reads the tenant's authority row once per request on the caller's client:
 * `legacy` / `cutover_in_progress` serve legacy; `pricing` serves the resolver at the head
 * revision; a missing or unknown row throws `PricingAuthorityMissingError` (fail closed, a 500 —
 * the row always exists, 0132, so its absence is corruption, never a silent legacy serve).
 * Under `pricing` the state carries the store's live time zone: the resolver reads `store_local`
 * bounds in it, and the read-down cursor carries it, so a zone change re-baselines the till.
 *
 * Only with `withBoundary` (the read-down, for its cursor) the state also carries the next future
 * price boundary for the store: the
 * earliest instant after `instant` at which a visible regular `each` event that can price this
 * store (Book scope, the default Zone or a Zone the store is or will be a member of, or this
 * Store's scope) or a visible Zone membership of the store starts or ends. Between boundaries no
 * published price for the store can change without a publish, so the read-down cursor carrying
 * this instant lets the delta read force a re-baseline exactly when a scheduled price takes
 * effect. It is deliberately conservative (every product, active or not): an early re-baseline
 * is harmless, a missed one sells at a stale price.
 *
 * `resolvePrices` bulk-loads the Book, the store's memberships and the requested products'
 * events once (the price-inquiry loaders) and runs the pure resolver per product at
 * (`instant`, head revision) in the state's store zone. A product with no price at the instant maps to
 * null; a resolver error, an unrepresentable price, a missing Book or no published revision to `error`:
 * none has a price, with no legacy fallback. A store with no live time zone (deleted) cannot resolve
 * `store_local` bounds, so every product is `error` — fail closed, never a guessed zone.
 */
import { Injectable } from "@nestjs/common";
import type { PoolClient } from "pg";

import {
  changeLogPairsSince,
  PricingAuthorityMissingError,
  type SellPathPrice,
  type ShadowRow,
  type ShadowTally,
  type ReadStateOptions,
  type SellPathPricingPort,
  type SellPathPricingState,
} from "../catalog";
import type { OfferPackPricingCurrencyPort } from "../offers";
import { liveStoreTimezone } from "../stores";
import {
  loadBook,
  loadEvents,
  loadMemberships,
  LOCAL_TEXT,
  VISIBLE_AT,
  wallClock,
} from "./inquiry/price-inquiry.repository";
import { classifyPair, emptyPairCounts, type LegacyValue } from "./legacy-import/equivalence";
import { lastImportRun } from "./legacy-import/legacy-import.repository";
import { oldestRevision, projectionCheck, storeRevisions } from "./legacy-import/projection-check";
import { tenantAuthority, tenantAuthorityState } from "./pricing-authority";
import { pricingRevisionAt } from "./pricing-revision";
import { membershipInterval, resolvePrice } from "./resolution/resolve";
import { localWallClockToInstant } from "./resolution/store-local-time";
import type { PriceResolution, ResolutionData, ResolutionPriceBook, ResolutionPriceEvent, ResolutionStore } from "./resolution/types";

type Queryable = Pick<PoolClient, "query">;

const SELL_UNIT = "each";

/** A visible event's interval bounds, as the boundary scan reads them. */
interface BoundaryRow {
  time_basis: string;
  effective_from: Date | null;
  effective_to: Date | null;
  effective_from_local: string | null;
  effective_to_local: string | null;
}

@Injectable()
export class PricingSellPathAdapter implements SellPathPricingPort, OfferPackPricingCurrencyPort {
  async readState(
    client: Queryable,
    tenantId: string,
    storeId: string,
    instant: Date,
    options: ReadStateOptions = {},
  ): Promise<SellPathPricingState> {
    const row = await tenantAuthorityState(client, tenantId);
    if (row === null) throw new PricingAuthorityMissingError();
    const { authority, flipSequence } = row;
    if (authority === "legacy" || authority === "cutover_in_progress") {
      return { servedAuthority: "legacy", headRevision: null, nextBoundaryMs: null, storeTimezone: null, flipSequence };
    }
    if (authority !== "pricing") throw new PricingAuthorityMissingError();
    const headRevision = await pricingRevisionAt(client, tenantId, undefined);
    const storeTimezone = await liveStoreTimezone(client, tenantId, storeId);
    const nextBoundaryMs =
      options.withBoundary === true && headRevision !== null && storeTimezone !== null
        ? await this.nextBoundary(client, tenantId, storeId, storeTimezone, headRevision, instant)
        : null;
    return { servedAuthority: "pricing", headRevision, nextBoundaryMs, storeTimezone, flipSequence };
  }

  async resolvePrices(
    client: Queryable,
    input: {
      readonly tenantId: string;
      readonly storeId: string;
      readonly productIds: readonly string[];
      readonly state: SellPathPricingState;
      readonly instant: Date;
    },
  ): Promise<ReadonlyMap<string, SellPathPrice | "error" | null>> {
    const { tenantId, storeId, productIds, state, instant } = input;
    if (state.servedAuthority !== "pricing") {
      // A caller bug, not data: legacy rows keep their COALESCE and never reach the resolver.
      throw new Error("sell-path pricing resolution requested under legacy authority");
    }
    const prices = new Map<string, SellPathPrice | "error" | null>(productIds.map((id) => [id, "error"]));
    if (state.headRevision === null || state.storeTimezone === null) return prices;
    const { resolved } = await this.resolveAt(client, tenantId, storeId, state.storeTimezone, state.headRevision, productIds, instant);
    for (const [productId, result] of resolved) {
      if (result.status === "priced") prices.set(productId, { price: result.price, currencyCode: result.currencyCode });
      else if (result.status === "unpriced" && result.reason === "no_price") prices.set(productId, null);
    }
    return prices;
  }

  /**
   * RTV-19 (spec 044 §5.1, PR-11 shadow): classify each served legacy row against the resolver at
   * (`instant`, head revision) in the store's live zone, with the sweep's own rule
   * (`classifyPair`, `import_lag` from the last import's change-log watermark). Null when there is
   * nothing to compare: the tenant was never imported (no watermark), or the store has no live zone.
   * RTV-19 A2: an equal priced pair of an operating store must also be in its projection
   * (`projection-check.ts`), else it is `unexplained`.
   * Read-only; ids and counts only leave this method.
   */
  async shadowCompare(
    client: Queryable,
    input: {
      readonly tenantId: string;
      readonly storeId: string;
      readonly rows: readonly ShadowRow[];
      readonly instant: Date;
    },
  ): Promise<ShadowTally | null> {
    const { tenantId, storeId, rows, instant } = input;
    const run = await lastImportRun(client, tenantId);
    if (run === null) return null;
    const timezone = await liveStoreTimezone(client, tenantId, storeId);
    if (timezone === null) return null;
    const revision = (await pricingRevisionAt(client, tenantId, undefined)) ?? 0;
    const productIds = rows.map((r) => r.productId);
    const reached = await storeRevisions(client, tenantId, [storeId], revision);
    const current = reached.get(storeId);
    const { resolved, data } = await this.resolveAt(
      client, tenantId, storeId, timezone, revision, productIds, instant, oldestRevision(reached, revision),
    );
    const inProjection =
      current === undefined ? () => true : projectionCheck({ id: storeId, tenantId, timezone }, current, data.book, data.memberships);
    const eventsOf = new Map<string, ResolutionPriceEvent[]>(productIds.map((productId) => [productId, []]));
    for (const event of data.events) eventsOf.get(event.productId)?.push(event);
    const lag = new Set(
      (await changeLogPairsSince(client, tenantId, run.watermark, { storeId, productIds })).map((p) => p.productId),
    );
    const tally = emptyPairCounts();
    for (const row of rows) {
      // `source` does not change the class; the read-down row does not say which legacy row priced it.
      const legacy: LegacyValue =
        row.price === null || row.currencyCode === null
          ? { status: "unpriced" }
          : { status: "priced", price: row.price, currencyCode: row.currencyCode, source: "product" };
      const cls = classifyPair(legacy, resolved.get(row.productId)!, lag.has(row.productId));
      const missing =
        cls === "equal" && legacy.status === "priced" && !inProjection(legacy, row.productId, eventsOf.get(row.productId)!, instant);
      tally[missing ? "unexplained" : cls]++;
    }
    return tally;
  }

  /**
   * The resolver's answer per product for one store at (`instant`, `revision`) in `timezone`, and the
   * data it read: the rows visible at any revision from `sinceRevision` to `revision`.
   */
  private async resolveAt(
    client: Queryable,
    tenantId: string,
    storeId: string,
    timezone: string,
    revision: number,
    productIds: readonly string[],
    instant: Date,
    sinceRevision = revision,
  ): Promise<{ resolved: Map<string, PriceResolution>; data: ResolutionData }> {
    const resolved = new Map<string, PriceResolution>();
    if (productIds.length === 0) return { resolved, data: { book: null, memberships: [], events: [] } };
    const book = await loadBook(client, tenantId);
    const store: ResolutionStore = { id: storeId, tenantId, timezone };
    // No Book: the resolver answers `unpriced(no_price_book)` for every product, as the sweep reads it.
    const data: ResolutionData =
      book === null
        ? { book, memberships: [], events: [] }
        : {
            book,
            memberships: await loadMemberships(client, { tenantId, bookId: book.id, storeId, revision, sinceRevision }),
            events: (
              await loadEvents(client, { tenantId, bookId: book.id, storeId, productIds, sellUnit: SELL_UNIT, revision, sinceRevision })
            ).events,
          };
    for (const productId of productIds) resolved.set(productId, resolvePrice(productId, SELL_UNIT, store, instant, revision, data));
    return { resolved, data };
  }

  async pricingCurrency(client: Queryable, tenantId: string): Promise<string | null | undefined> {
    const authority = await tenantAuthority(client, tenantId);
    if (authority === "legacy" || authority === "cutover_in_progress") return undefined;
    if (authority !== "pricing") throw new PricingAuthorityMissingError();
    const book = await loadBook(client, tenantId);
    return book?.currencyCode ?? null;
  }

  /**
   * The next future boundary (see the header) for the store in its live zone `timezone`, or null
   * when no Book or no future boundary is published at the head revision.
   */
  private async nextBoundary(
    client: Queryable,
    tenantId: string,
    storeId: string,
    timezone: string,
    revision: number,
    instant: Date,
  ): Promise<number | null> {
    const book: ResolutionPriceBook | null = await loadBook(client, tenantId);
    if (book === null) return null;
    const memberships = await loadMemberships(client, { tenantId, bookId: book.id, storeId, revision });
    const zoneIds = [...new Set([book.defaultZoneId, ...memberships.map((m) => m.priceZoneId)])];
    const r = await client.query<BoundaryRow>(
      `SELECT e.time_basis, e.effective_from, e.effective_to,
              ${LOCAL_TEXT("e.effective_from_local")} AS effective_from_local,
              ${LOCAL_TEXT("e.effective_to_local")} AS effective_to_local
         FROM price_events e
        WHERE e.tenant_id = $1::uuid AND e.price_book_id = $2::uuid
          AND e.sell_unit = '${SELL_UNIT}' AND e.price_kind = 'regular'
          AND (e.scope = 'book'
               OR (e.scope = 'zone' AND e.price_zone_id = ANY($5::uuid[]))
               OR (e.scope = 'store' AND e.store_id = $4::uuid))
          AND ${VISIBLE_AT("e", "$3")}
      `,
      [tenantId, book.id, revision, storeId, zoneIds],
    );
    const afterMs = instant.getTime();
    let next: number | null = null;
    const consider = (ms: number | null): void => {
      if (ms !== null && ms > afterMs && (next === null || ms < next)) next = ms;
    };
    for (const row of r.rows) {
      if (row.time_basis === "store_local") {
        const from = wallClock(row.effective_from_local);
        const to = wallClock(row.effective_to_local);
        consider(from === null ? null : localWallClockToInstant(from, timezone).getTime());
        consider(to === null ? null : localWallClockToInstant(to, timezone).getTime());
      } else {
        consider(row.effective_from?.getTime() ?? null);
        consider(row.effective_to?.getTime() ?? null);
      }
    }
    for (const membership of memberships) {
      const interval = membershipInterval(membership);
      consider(interval.from);
      consider(interval.to);
    }
    return next;
  }
}
