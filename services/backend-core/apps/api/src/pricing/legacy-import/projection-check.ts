/**
 * RTV-19 A2 — the projection-level check (spec 044 §5.2): does the pricing projection a till of a
 * Store would receive carry the legacy price at the instant, or none for a product legacy leaves
 * unpriced (a price left behind there would let the till sell it)?
 *
 * The resolver-level comparison (`equivalence.ts`) reads the resolver at the tenant's head. A till
 * reads something else: its Store's own revision, the newest one the fan-out recorded for it, cut
 * at that revision's publish instant and rendered by the stream's projector. This check runs that
 * projector on the events already loaded, so it catches a Store a publish failed to reach, a
 * segment lost at the floor and an amount rendered differently (`12.5` vs `12.5000`).
 *
 * An inactive Store is not checked: a publish does not reach it, and reactivating it records the
 * tenant's head for it in the same transaction (`bootstrapStore`), so its rows are behind by design.
 *
 * A Store behind the head still holds what a later revision ended, so the caller loads the rows visible
 * at any revision from the oldest one compared ({@link oldestRevision}) to the head; the projector and
 * the resolver each keep the rows of their own revision.
 *
 * It reads one instant: a change scheduled in a lagging Store's projection and since cancelled at the
 * head is seen only once it starts.
 *
 * It answers yes or no only: no price leaves it.
 */
import type { PoolClient } from "pg";

import { liveAndNamedStores } from "../../stores";
import { keyProjector } from "../pos-stream/projection";
import type { ResolutionPriceBook, ResolutionPriceEvent, ResolutionStore, ResolutionZoneMembership } from "../resolution/types";
import type { LegacyValue } from "./equivalence";

/** A Store's current revision and the floor of its projection. */
interface StoreRevision {
  readonly revision: number;
  readonly floorMs: number;
}

/**
 * The newest revision, at most `head`, that reached each operating Store of `storeIds`: null when none
 * did, no entry for a Store that is not operating. Bounded by the head the caller
 * resolves at, so a publish committed in between cannot pair a new revision with older events.
 */
export async function storeRevisions(
  client: Pick<PoolClient, "query">,
  tenantId: string,
  storeIds: readonly string[],
  head: number,
): Promise<Map<string, StoreRevision | null>> {
  const wanted = new Set(storeIds);
  const operating = (await liveAndNamedStores(client, tenantId, [])).filter((s) => wanted.has(s.id)).map((s) => s.id);
  const r = await client.query<{ store_id: string; revision_no: string; published_at: Date }>(
    `SELECT DISTINCT ON (s.store_id) s.store_id::text AS store_id, s.revision_no::text AS revision_no, r.published_at
       FROM pricing_revision_stores s
       JOIN pricing_revisions r ON r.tenant_id = s.tenant_id AND r.revision_no = s.revision_no
      WHERE s.tenant_id = $1::uuid AND s.store_id = ANY($2::uuid[]) AND s.revision_no <= $3::bigint
      ORDER BY s.store_id, s.revision_no DESC`,
    [tenantId, operating, head],
  );
  const reached = new Map<string, StoreRevision | null>(operating.map((id) => [id, null]));
  for (const row of r.rows) reached.set(row.store_id, { revision: Number(row.revision_no), floorMs: row.published_at.getTime() });
  return reached;
}

/** The oldest revision among those Stores, `head` when none is behind it. */
export function oldestRevision(reached: ReadonlyMap<string, StoreRevision | null>, head: number): number {
  let oldest = head;
  for (const store of reached.values()) if (store !== null && store.revision < oldest) oldest = store.revision;
  return oldest;
}

/** Whether the projection of one key at an instant agrees with `legacy`. */
type ProjectionCheck = (
  legacy: LegacyValue,
  productId: string,
  events: readonly ResolutionPriceEvent[],
  at: Date,
) => boolean;

/** The check for one Store. A Store no revision reached, or a tenant with no Book, has an empty projection. */
export function projectionCheck(
  store: ResolutionStore,
  current: StoreRevision | null,
  book: ResolutionPriceBook | null,
  memberships: readonly ResolutionZoneMembership[],
): ProjectionCheck {
  if (current === null || book === null) return (legacy) => legacy.status === "unpriced";
  const project = keyProjector({ store, revision: current.revision, floorMs: current.floorMs, book, memberships });
  return (legacy, productId, events, at) => {
    // The projection says nothing before its floor: an instant read just before the publish is the floor's.
    const atMs = Math.max(at.getTime(), current.floorMs);
    const segment = project(productId, "each", events).entry?.segments.find(
      (s) => Date.parse(s.from) <= atMs && (s.to === null || atMs < Date.parse(s.to)),
    );
    if (legacy.status === "unpriced") return segment === undefined;
    return segment !== undefined && segment.amount === legacy.price && segment.currencyCode === legacy.currencyCode;
  };
}
