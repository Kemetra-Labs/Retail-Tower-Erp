/**
 * RT-1702: the books cutover status, derived from the posting rows of the tenant's latest batch (never stored, so it
 * cannot drift from what the Connector acknowledged). Pure.
 *
 *   store:  any part dead-lettered -> failed; every part posted -> posted; some posted -> posting; else waiting.
 *   batch:  any work item dead-lettered -> failed; the ledger posted -> posted (it is offered only after every stock
 *           part, and the Connector posts it only when Temporary Opening ends at zero); anything posted -> posting;
 *           else submitted.
 */
import type { CutoverPartState } from "../catalog";

export type BooksCutoverStatus = "not_started" | "submitted" | "posting" | "posted" | "failed";
export type StoreOpeningStatus = "waiting" | "posting" | "posted" | "failed";

export interface StoreOpeningView {
  readonly storeId: string;
  readonly status: StoreOpeningStatus;
  readonly failureCode: string | null;
}

export interface BatchView {
  readonly status: Exclude<BooksCutoverStatus, "not_started">;
  readonly failureCode: string | null;
  readonly stores: StoreOpeningView[];
  /** A failed batch may be replaced only while nothing of it posted and no stock part still waits for the Connector. */
  readonly replaceable: boolean;
}

const isDone = (p: CutoverPartState): boolean => p.status === "posted" || p.status === "verified_noop";
const isRejected = (p: CutoverPartState): boolean => p.status === "permanently_rejected";

/**
 * The Connector's refusal code: it rides at the start of the rejection message as `<code>: <text>` (posting-feed
 * 1.21.0-draft, RT-1703 correction (a)); otherwise the rejection category. At most 100 characters.
 */
export function failureCodeOf(p: CutoverPartState): string | null {
  const coded = /^([a-z][a-z0-9_]{0,99}):/.exec(p.rejectionMessage ?? "");
  const code = coded?.[1] ?? p.rejectionCategory;
  return code === null ? null : code.slice(0, 100);
}

function storeView(storeId: string, parts: readonly CutoverPartState[]): StoreOpeningView {
  const rejected = parts.find(isRejected);
  if (rejected) return { storeId, status: "failed", failureCode: failureCodeOf(rejected) };
  const done = parts.filter(isDone).length;
  const status: StoreOpeningStatus = done === parts.length ? "posted" : done > 0 ? "posting" : "waiting";
  return { storeId, status, failureCode: null };
}

export function batchView(parts: readonly CutoverPartState[]): BatchView {
  const byStore = new Map<string, CutoverPartState[]>();
  for (const p of parts) {
    if (p.kind !== "opening_stock" || p.storeId === null) continue;
    byStore.set(p.storeId, [...(byStore.get(p.storeId) ?? []), p]);
  }
  const stores = [...byStore].map(([storeId, own]) => storeView(storeId, own));
  const ledger = parts.find((p) => p.kind === "opening_ledger");
  const rejected = ledger && isRejected(ledger) ? ledger : parts.find(isRejected);
  const anyDone = parts.some(isDone);
  const stockWaiting = parts.some((p) => p.kind === "opening_stock" && !isDone(p) && !isRejected(p));
  if (rejected) {
    return { status: "failed", failureCode: failureCodeOf(rejected), stores, replaceable: !anyDone && !stockWaiting };
  }
  const status = ledger && isDone(ledger) ? "posted" : anyDone ? "posting" : "submitted";
  return { status, failureCode: null, stores, replaceable: false };
}
