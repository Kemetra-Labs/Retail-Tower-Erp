/**
 * RT-1695 — the shape of the lost-demand summary (`consoleGetLostDemandSummary`, `catalog/lost-demand.yaml`). Pure:
 * the grouped rows come from one SQL statement (`lost-demand.repository.ts`), and this file turns them into the wire
 * body. Counts only; no operator, terminal, price or value ever reaches it.
 */
import type { LostDemandReason, SummaryGroup } from "./lost-demand.dto";

/** One grouped row as the repository reads it (counts as text: `bigint` sums). */
export interface SummaryGroupRow {
  /** `item_kind` for `group_by=item`; null otherwise. */
  readonly k_kind: string | null;
  readonly k_value: string;
  readonly events: string;
  readonly quantity: string;
  readonly first_day: string;
  readonly last_day: string;
}

type GroupKey =
  | { readonly productId: string }
  | { readonly barcode: string }
  | { readonly descriptionNormalized: string }
  | { readonly reason: LostDemandReason }
  | { readonly storeId: string }
  | { readonly day: string };

interface SummaryRow {
  readonly key: GroupKey;
  readonly events: number;
  readonly quantity: number;
  readonly firstSeenDay: string;
  readonly lastSeenDay: string;
}

export interface LostDemandSummary {
  readonly from: string;
  readonly to: string;
  readonly groupBy: SummaryGroup;
  readonly asOf: string;
  readonly completeness: "received_only";
  readonly scope: { readonly storeCount: number };
  readonly totals: { readonly events: number; readonly quantity: number };
  readonly rows: readonly SummaryRow[];
  readonly truncated: boolean;
  readonly gaps: readonly ["terminals_may_hold_unsent_events"];
}

export interface SummaryShapeInput {
  readonly from: string;
  readonly to: string;
  readonly groupBy: SummaryGroup;
  readonly limit: number;
  readonly storeCount: number;
  readonly asOf: Date;
  readonly totals: { readonly events: string; readonly quantity: string };
  /** Up to `limit + 1` rows in wire order: the extra row only says that more groups exist. */
  readonly groups: readonly SummaryGroupRow[];
}

const ITEM_KEY_FIELD: Readonly<Record<string, "productId" | "barcode" | "descriptionNormalized">> = {
  product: "productId",
  barcode: "barcode",
  text: "descriptionNormalized",
};

function keyOf(groupBy: SummaryGroup, row: SummaryGroupRow): GroupKey {
  switch (groupBy) {
    case "item": {
      const field = ITEM_KEY_FIELD[row.k_kind ?? ""];
      if (field === undefined) throw new Error(`lost-demand summary: unknown item kind ${String(row.k_kind)}`);
      return { [field]: row.k_value } as GroupKey;
    }
    case "reason":
      return { reason: row.k_value as LostDemandReason };
    case "store":
      return { storeId: row.k_value };
    case "day":
      return { day: row.k_value };
  }
}

/** The wire body of the summary. */
export function shapeSummary(input: SummaryShapeInput): LostDemandSummary {
  const kept = input.groups.slice(0, input.limit);
  return {
    from: input.from,
    to: input.to,
    groupBy: input.groupBy,
    asOf: input.asOf.toISOString(),
    completeness: "received_only",
    scope: { storeCount: input.storeCount },
    totals: { events: Number(input.totals.events), quantity: Number(input.totals.quantity) },
    rows: kept.map((row) => ({
      key: keyOf(input.groupBy, row),
      events: Number(row.events),
      quantity: Number(row.quantity),
      firstSeenDay: row.first_day,
      lastSeenDay: row.last_day,
    })),
    truncated: input.groups.length > input.limit,
    gaps: ["terminals_may_hold_unsent_events"],
  };
}
