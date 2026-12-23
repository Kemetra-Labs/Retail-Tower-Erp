/**
 * RTV-20 B3 — the store pricing projection of one pair `(storeRevision, timeBasisEpoch)`
 * (`pricing/pos-pricing.yaml`; spec 043 §5.1, spec 044 §14.5 B3). Pure: no I/O, no clock.
 *
 * `resolveTimeline` is the only engine. For each key the rows are those of a window wider than every
 * boundary (`resolveTimelineAfter`); the window end is served as `to: null`; unpriced and `error` stretches are dropped
 * (a gap: not sellable); then the floor (the pair's publish instant) drops what ended by then. A
 * kept segment keeps its real `from`. So the rows depend on the pair and the Store's time zone
 * only, never on when they are generated.
 */
import { createHash } from "node:crypto";

import { eventInterval } from "../resolution/resolve";
import { resolveTimelineAfter } from "../resolution/timeline";
import type {
  PriceResolution,
  ResolutionData,
  ResolutionPriceBook,
  ResolutionPriceEvent,
  ResolutionStore,
  ResolutionZoneMembership,
} from "../resolution/types";

/** `timeBasisEpoch` is 0 for every Store until RT-279 ships a time-zone history contract. */
export const TIME_BASIS_EPOCH = 0;

/** 9999-12-31T23:59:59.999Z, the last instant the contract's four-digit year can carry. */
const LAST_INSTANT_MS = 253_402_300_799_999;

interface ProjectionSegment {
  readonly from: string;
  readonly to: string | null;
  readonly amount: string;
  readonly currencyCode: string;
  readonly taxPriceBasis: "inclusive" | "exclusive";
  readonly provenance: {
    readonly origin: "pricing";
    readonly sourceScope: "book" | "zone" | "store";
    readonly priceEventId: string;
    readonly priceKind: "regular";
    readonly pricingRevision: number;
  };
}

export interface ProjectionEntry {
  readonly productId: string;
  readonly sellUnit: string;
  readonly segments: readonly ProjectionSegment[];
}

/** What every key of one projection shares. */
export interface ProjectionContext {
  readonly store: ResolutionStore;
  readonly revision: number;
  /** The pair's floor: the revision's publish instant, whole milliseconds. */
  readonly floorMs: number;
  readonly book: ResolutionPriceBook;
  readonly memberships: readonly ResolutionZoneMembership[];
}

type ErrorReason = Extract<PriceResolution, { status: "error" }>["reason"];

export interface ProjectedKey {
  readonly productId: string;
  readonly sellUnit: string;
  /** Null when no segment is left: such a key is not an entry. */
  readonly entry: ProjectionEntry | null;
  /** The reason of each stretch the resolver answered with `error` that would otherwise be served. */
  readonly errors: readonly ErrorReason[];
}

const instant = (ms: number): string => new Date(ms).toISOString();

/**
 * Projects keys of one pair. Store-local bounds are converted once per distinct event, by the
 * resolver's own `eventInterval`, and handed to it as absolute instants with a UTC store: the same
 * boundaries and the same winners, without repeating the time zone conversion at every boundary.
 */
export function keyProjector(
  ctx: ProjectionContext,
): (productId: string, sellUnit: string, events: readonly ResolutionPriceEvent[]) => ProjectedKey {
  const utcStore: ResolutionStore = { ...ctx.store, timezone: "UTC" };
  const localBounds = new Map<string, ReturnType<typeof eventInterval>>();
  const boundsOf = (event: ResolutionPriceEvent): ReturnType<typeof eventInterval> => {
    const id = `${event.effectiveFromLocal?.getTime()}|${event.effectiveToLocal?.getTime()}`;
    const known = localBounds.get(id);
    if (known !== undefined) return known;
    const bounds = eventInterval(event, ctx.store.timezone);
    localBounds.set(id, bounds);
    return bounds;
  };
  const absolute = (event: ResolutionPriceEvent): ResolutionPriceEvent => {
    if (event.timeBasis !== "store_local") return event;
    const bounds = boundsOf(event);
    return {
      ...event,
      timeBasis: "absolute",
      effectiveFrom: bounds === null ? null : new Date(bounds.from),
      effectiveTo: bounds === null || bounds.to === null ? null : new Date(bounds.to),
      effectiveFromLocal: null,
      effectiveToLocal: null,
    };
  };

  return (productId, sellUnit, events) => {
    const data: ResolutionData = { book: ctx.book, memberships: ctx.memberships, events: events.map(absolute) };
    const timeline = resolveTimelineAfter(productId, sellUnit, utcStore, ctx.floorMs, ctx.revision, data);
    if (timeline === null) return { productId, sellUnit, entry: null, errors: [] };
    const segments: ProjectionSegment[] = [];
    const errors: ErrorReason[] = [];
    for (const { fromMs, toMs, result } of timeline.segments) {
      const open = toMs === timeline.endMs || toMs > LAST_INSTANT_MS;
      if ((!open && toMs <= ctx.floorMs) || fromMs > LAST_INSTANT_MS || result.status === "unpriced") continue;
      if (result.status === "error") {
        errors.push(result.reason);
        continue;
      }
      const { sourceScope, priceEventId, priceKind } = result.provenance;
      segments.push({
        from: instant(fromMs),
        to: open ? null : instant(toMs),
        amount: result.price,
        currencyCode: result.currencyCode,
        taxPriceBasis: result.taxPriceBasis,
        provenance: { origin: "pricing", sourceScope, priceEventId, priceKind, pricingRevision: ctx.revision },
      });
    }
    return { productId, sellUnit, entry: segments.length === 0 ? null : { productId, sellUnit, segments }, errors };
  };
}

export interface ProjectionSummary {
  readonly entryCount: number;
  readonly contentHash: string;
}

/** The contract's pinned `contentHash` and `entryCount`. Entries must arrive in `productId`, `sellUnit` order. */
export class ProjectionHasher {
  private readonly hash = createHash("sha256");
  private entryCount = 0;

  add(entry: ProjectionEntry): void {
    this.entryCount += 1;
    for (const s of entry.segments) {
      const p = s.provenance;
      const line = [
        entry.productId, entry.sellUnit, s.from, s.to, s.amount, s.currencyCode, s.taxPriceBasis,
        p.origin, p.sourceScope, p.priceEventId, p.priceKind, p.pricingRevision,
      ];
      this.hash.update(`${JSON.stringify(line)}\n`, "utf8");
    }
  }

  finish(): ProjectionSummary {
    return { entryCount: this.entryCount, contentHash: `sha256:${this.hash.digest("hex")}` };
  }
}
