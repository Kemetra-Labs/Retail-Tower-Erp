/**
 * RT-1702: the work item of an opening posting row (posting-feed.yaml 1.21.0-draft, RT-1703), built from the batch's
 * FROZEN part only (`books_cutover_parts`): its body under `openingStock` or `openingLedger`, the batch's cutover date as
 * the business date, and the stored `payloadHash`. The live item, warehouse and party data are never read again.
 */
import type { PoolClient } from "pg";

import { openingPartSource, type OpeningPostingKind, type OpeningStockBody } from "./books-cutover.store";

export type OpeningWorkItem = {
  readonly workItemRef: string;
  readonly kind: OpeningPostingKind;
  readonly sourceSystem: string;
  readonly externalId: string;
  readonly payloadHash: string;
  /** The cutover date: every opening document posts on it (an opening invoice on its own date, Connector side). */
  readonly businessDate: string;
  readonly itemCursor: string;
} & { readonly openingStock?: object; readonly openingLedger?: object };

/**
 * An opening posting row whose work item cannot be offered: its part is not visible, or the part's hash is not the
 * row's. The feed re-offers it under the retry budget and dead-letters it visibly, never offering a drifted body.
 */
export class OpeningWorkItemNotBuildableError extends Error {
  constructor(workItemRef: string, reason: "not_visible" | "payload_drift") {
    super(`posting ${workItemRef}: opening work item not buildable (${reason})`);
    this.name = "OpeningWorkItemNotBuildableError";
  }
}

/** The frozen part holds ERPNext names; `posting-feed.yaml` carries each as a typed reference. */
function stockOnTheWire(body: OpeningStockBody): object {
  return {
    ...body,
    warehouseRef: { doctype: "Warehouse", name: body.warehouseRef },
    lines: body.lines.map((l) => ({ ...l, erpnextItemRef: { doctype: "Item", name: l.erpnextItemRef } })),
  };
}

export async function buildOpeningWorkItem(
  client: PoolClient,
  row: {
    readonly id: string;
    readonly kind: OpeningPostingKind;
    readonly sourceSystem: string;
    readonly externalId: string;
    readonly payloadHash: string;
    readonly sequence: string;
  },
): Promise<OpeningWorkItem> {
  const source = await openingPartSource(client, row.id);
  if (source === null) throw new OpeningWorkItemNotBuildableError(row.id, "not_visible");
  if (source.payloadHash !== row.payloadHash) throw new OpeningWorkItemNotBuildableError(row.id, "payload_drift");
  return {
    workItemRef: row.id,
    kind: row.kind,
    sourceSystem: row.sourceSystem,
    externalId: row.externalId,
    payloadHash: row.payloadHash,
    businessDate: source.cutoverDate,
    itemCursor: row.sequence,
    ...(row.kind === "opening_stock"
      ? { openingStock: stockOnTheWire(source.body as OpeningStockBody) }
      : { openingLedger: source.body }),
  };
}
