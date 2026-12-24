/**
 * 010-pos-catalog-read-down-consumption — `ReadDownClient` interface (DI seam).
 *
 * The CONCRETE HTTP client (`createReadDownClient`, T020/T021) is BLOCKED on
 * D-DEPLOY (#349): it consumes the generated `api-types.ts` snapshot type, which
 * cannot be re-pinned until the backend serves the deployed contract. Until then
 * the driver (T037/T038) depends only on this INTERFACE — the canonical DI seam —
 * and tests inject a fake. When T021 lands, `createReadDownClient` implements this
 * interface unchanged and the driver wiring (T039) is unaffected.
 *
 * The fetch outcome mirrors the contract's transport-result union
 * (contracts/backend-catalogue-snapshot.md): a reachable+valid snapshot (`ok`), an
 * unreachable backend (`no_connection`), or a reached-but-failed request
 * (`failed`, e.g. non-2xx / malformed body). The raw response body is NEVER
 * surfaced on a failure (P7/NFR-3) — only the discriminator.
 */

import type { SellableCatalogRow, UnpricedCatalogRow } from './map-sellable-row.js';

/** A reachable backend returned a usable snapshot. */
export interface ReadDownFetchOk {
  kind: 'ok';
  /** Opaque backend snapshot/version id (provenance; carried into freshness). */
  sourceSnapshotId: string | null;
  /** The sellable catalogue rows for the device-principal's (tenant, store). */
  rows: SellableCatalogRow[];
  /** RTV-20: active products without a current price; only under `pricing`. */
  unpricedRows?: UnpricedCatalogRow[];
  /**
   * RT-1485 (pricing bundle B): the pricing authority the snapshot was served under, when the
   * server emitted a known value. RTV-20: it becomes the till's own authority when the snapshot is
   * promoted. Never a sellability input for one row. Absent when the server predates the field or
   * sent an unknown value (which must not poison the snapshot).
   */
  pricingAuthority?: 'legacy' | 'pricing';
}

/** The backend was unreachable (offline / DNS / connection refused / timeout). */
export interface ReadDownFetchNoConnection {
  kind: 'no_connection';
}

/** The backend was reached but the request failed (non-2xx / malformed body). */
export interface ReadDownFetchFailed {
  kind: 'failed';
}

/**
 * RT-215 decision 2 — Backend-Core answered 401: the device credential was
 * refused. Distinct from `failed` so the device-revoked flow can tell it apart
 * (the device-401 detector confirms it with a second call). The driver treats
 * it like any other failed fetch: the prior catalogue is preserved.
 */
export interface ReadDownFetchDeviceUnauthorized {
  kind: 'device_unauthorized';
}

/**
 * RTV-20 — 409 `pos_upgrade_required`: the tenant is on `pricing` and this build did not say that it
 * can follow. The catalogue stays, and only the normal interval asks again.
 */
export interface ReadDownFetchUpgradeRequired {
  kind: 'upgrade_required';
}

export type ReadDownFetchResult =
  | ReadDownFetchOk
  | ReadDownFetchNoConnection
  | ReadDownFetchFailed
  | ReadDownFetchUpgradeRequired
  | ReadDownFetchDeviceUnauthorized;

/**
 * RT-1487 — one ordered change from `posGetCatalogDeltas` (decisions 424–431).
 * `upsert` carries the full sellable row; `remove_from_sellable` is the explicit
 * tombstone (the product leaves the sellable stream: retired or unpriced).
 * RTV-20: `upsert_unpriced` is an `upsert` that carried `unpriced_row`.
 */
export type ReadDownDeltaOp =
  | { op: 'upsert'; productId: string; row: SellableCatalogRow }
  | { op: 'upsert_unpriced'; productId: string; row: UnpricedCatalogRow }
  | { op: 'remove_from_sellable'; productId: string };

/**
 * RT-1487 — outcome of a delta fetch. `ok` holds every op of every page, in
 * order, and the advanced cursor. `snapshot_required` is the contract's 409: the
 * stored cursor is older than the server's retained change log, so the caller
 * re-baselines with a full snapshot. The other kinds mirror the snapshot fetch.
 */
export type ReadDownDeltaResult =
  | { kind: 'ok'; cursor: string; ops: ReadDownDeltaOp[] }
  | { kind: 'snapshot_required' }
  | ReadDownFetchNoConnection
  | ReadDownFetchFailed
  | ReadDownFetchUpgradeRequired
  | ReadDownFetchDeviceUnauthorized;

export interface ReadDownClient {
  /**
   * Fetch the current catalogue snapshot for the device-principal's scope.
   * Resolves to a typed outcome; NEVER rejects (transport faults are mapped to
   * `no_connection` / `failed`). The device token is attached main-process-side
   * (`Authorization: Bearer <device_token>`, plan AD-7) and never surfaced here.
   */
  fetchSnapshot(): Promise<ReadDownFetchResult>;
  /**
   * RT-1487 — fetch the changes after `since` (the cursor of the last applied
   * snapshot or delta). Same transport rules as `fetchSnapshot`. Optional: a
   * client without it keeps the snapshot-only behaviour.
   */
  fetchDeltas?(since: string): Promise<ReadDownDeltaResult>;
}
