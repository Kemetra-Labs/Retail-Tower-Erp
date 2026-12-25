/**
 * RTV-111: the work item of a `drawer_cash` posting row (posting-feed.yaml 1.24.0-draft). The fact itself is append-only
 * (`shift_cash_movements`, `shift_closes`), so its body is built from it each time and compared with the hash stored when
 * the row was written; a body that no longer matches is never offered.
 */
import { createHash } from "node:crypto";

import type { PoolClient } from "pg";

import { canonicalJson } from "../../common/hashing/canonical-json";
import { readMovementToPost, type DrawerCashFact, type DrawerCashFactRef } from "../../pos-shifts";
import { readCountedDifferenceToPost } from "../../shift-closes";

export const DRAWER_CASH_KIND = "drawer_cash";
export const DRAWER_CASH_SOURCE_SYSTEM = "retail-tower";

/** The provenance key: ERPNext holds at most one submitted document for it. */
export const drawerCashExternalId = (ref: DrawerCashFactRef): string => `${DRAWER_CASH_KIND}:${ref.fact}:${ref.id}`;

/** The contract's `DrawerCashPosting`. */
interface DrawerCashBody {
  readonly fact: DrawerCashFact["fact"];
  readonly shiftRef: string;
  readonly movementRef?: string;
  readonly storeId: string;
  readonly direction: DrawerCashFact["direction"];
  readonly reasonCode?: string;
  readonly amount: string;
  readonly currencyCode: string;
  readonly occurredAt: string;
  readonly dateCorrected?: true;
}

export interface DrawerCashWorkItem {
  readonly workItemRef: string;
  readonly kind: typeof DRAWER_CASH_KIND;
  readonly sourceSystem: string;
  readonly externalId: string;
  readonly payloadHash: string;
  /** The store-local day of the fact, stored with it. */
  readonly businessDate: string;
  /** 1, and one more each time a person sends the fact again: a late outcome of an earlier offer is told apart. */
  readonly resolutionVersion: number;
  readonly itemCursor: string;
  readonly drawerCash: DrawerCashBody;
}

/** What is posted, with the hash of its date and body. */
export interface DrawerCashSource {
  readonly storeId: string;
  readonly businessDate: string;
  readonly body: DrawerCashBody;
  readonly payloadHash: string;
}

function bodyOf(fact: DrawerCashFact): DrawerCashBody {
  return {
    fact: fact.fact,
    shiftRef: fact.shiftId,
    ...(fact.movementId === null ? {} : { movementRef: fact.movementId }),
    storeId: fact.storeId,
    direction: fact.direction,
    ...(fact.reasonCode === null ? {} : { reasonCode: fact.reasonCode }),
    amount: fact.amount,
    currencyCode: fact.currencyCode,
    occurredAt: fact.occurredAt.toISOString(),
    ...(fact.dateCorrected ? { dateCorrected: true } : {}),
  };
}

/** Null when no such fact is stored to post, or it is not visible to the tenant. */
export async function drawerCashSource(client: PoolClient, ref: DrawerCashFactRef): Promise<DrawerCashSource | null> {
  const read = ref.fact === "movement" ? readMovementToPost : readCountedDifferenceToPost;
  const fact = await read(client, ref.id);
  if (fact === null) return null;
  const body = bodyOf(fact);
  const businessDate = fact.postingDate;
  const payloadHash = createHash("sha256").update(canonicalJson({ businessDate, drawerCash: body })).digest("hex");
  return { storeId: fact.storeId, businessDate, body, payloadHash };
}

/**
 * A row whose work item cannot be offered: its fact is not visible, or its body is not the one hashed. The feed re-offers
 * it under the retry budget and dead-letters it visibly.
 */
export class DrawerCashWorkItemNotBuildableError extends Error {
  constructor(workItemRef: string, readonly reason: "not_visible" | "payload_drift") {
    super(`posting ${workItemRef}: drawer cash work item not buildable (${reason})`);
    this.name = "DrawerCashWorkItemNotBuildableError";
  }
}

/** The parts of a posting row that name its fact and the body it was written with. */
export interface DrawerCashRow {
  readonly id: string;
  readonly sourceRefId: string;
  readonly externalId: string;
  readonly payloadHash: string;
}

/** The row's fact as it was hashed; throws `DrawerCashWorkItemNotBuildableError` when it can't be offered. */
export async function drawerCashRowSource(client: PoolClient, row: DrawerCashRow): Promise<DrawerCashSource> {
  const variance: DrawerCashFactRef = { fact: "variance", id: row.sourceRefId };
  const isVariance = row.externalId === drawerCashExternalId(variance);
  const source = await drawerCashSource(client, isVariance ? variance : { fact: "movement", id: row.sourceRefId });
  if (source === null) throw new DrawerCashWorkItemNotBuildableError(row.id, "not_visible");
  if (source.payloadHash !== row.payloadHash) throw new DrawerCashWorkItemNotBuildableError(row.id, "payload_drift");
  return source;
}

export async function buildDrawerCashWorkItem(
  client: PoolClient,
  row: DrawerCashRow & {
    readonly sourceSystem: string;
    readonly sequence: string;
    readonly currentResolutionVersion: number | null;
  },
): Promise<DrawerCashWorkItem> {
  const source = await drawerCashRowSource(client, row);
  return {
    workItemRef: row.id,
    kind: DRAWER_CASH_KIND,
    sourceSystem: row.sourceSystem,
    externalId: row.externalId,
    payloadHash: row.payloadHash,
    businessDate: source.businessDate,
    resolutionVersion: row.currentResolutionVersion ?? 1,
    itemCursor: row.sequence,
    drawerCash: source.body,
  };
}

/** A `posted` answer to a drawer cash row. It is right whichever offer it answers: every offer carries the same body. */
export function saysDrawerCashPosted(ack: { readonly outcome: string }, row: { readonly kind?: string }): boolean {
  return row.kind === DRAWER_CASH_KIND && ack.outcome === "posted";
}
