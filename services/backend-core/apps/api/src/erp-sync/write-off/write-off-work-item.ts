/** RTV-32: the work item of a `stock_write_off` posting row (posting-feed.yaml 1.27.0-draft), built from its frozen row. */
import type { PoolClient } from "pg";

import { loadWriteOffPosting, type WriteOffPostingBody } from "../../inventory";

export const WRITE_OFF_KIND = "stock_write_off";

export interface WriteOffWorkItem {
  readonly workItemRef: string;
  readonly kind: typeof WRITE_OFF_KIND;
  readonly sourceSystem: string;
  readonly externalId: string;
  readonly payloadHash: string;
  readonly businessDate: string;
  /** 1, and one more each time a person sends the write-off again. */
  readonly resolutionVersion: number;
  readonly itemCursor: string;
  readonly stockWriteOff: WriteOffPostingBody;
}

/** A `posted` answer to a write-off row. It is right whichever offer it answers: every offer carries the same body. */
export function saysWriteOffPosted(ack: { readonly outcome: string }, row: { readonly kind?: string }): boolean {
  return row.kind === WRITE_OFF_KIND && ack.outcome === "posted";
}

/** Its frozen row is not visible: the feed re-offers it under the retry budget and dead-letters it visibly. */
export class WriteOffWorkItemNotBuildableError extends Error {
  constructor(workItemRef: string) {
    super(`posting ${workItemRef}: write-off work item not buildable (not_visible)`);
    this.name = "WriteOffWorkItemNotBuildableError";
  }
}

export async function buildWriteOffWorkItem(
  client: PoolClient,
  row: {
    readonly id: string;
    readonly sourceSystem: string;
    readonly externalId: string;
    readonly payloadHash: string;
    readonly sequence: string;
    readonly currentResolutionVersion: number | null;
  },
): Promise<WriteOffWorkItem> {
  const frozen = await loadWriteOffPosting(client, row.id);
  if (frozen === null) throw new WriteOffWorkItemNotBuildableError(row.id);
  return {
    workItemRef: row.id,
    kind: WRITE_OFF_KIND,
    sourceSystem: row.sourceSystem,
    externalId: row.externalId,
    payloadHash: row.payloadHash,
    businessDate: frozen.businessDate,
    resolutionVersion: row.currentResolutionVersion ?? 1,
    itemCursor: row.sequence,
    stockWriteOff: frozen.body,
  };
}
