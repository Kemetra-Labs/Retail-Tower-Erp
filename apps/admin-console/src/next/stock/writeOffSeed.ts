/**
 * RTV-143: what an expired or near-expiry batch carries to "Record a write-off", as RTV-65 does for
 * transfers. It travels in the history state; the person types the quantity, the reason and the
 * time, and only their submit records anything.
 */
import { UUID_PATTERN } from "@/lib/backend-envelope";
import {
  EMPTY_DRAFT,
  NEW_PANEL,
  WRITE_OFF_PATH,
  type WriteOffDraft,
  newLine,
} from "@/stock-core/writeOffLogic";
import { PANEL_DATA } from "../panel/usePanel";

export interface WriteOffSeed {
  storeId: string;
  productId: string;
  productName: string;
  /** The batch, and its code so the form can show it before the batch list does. */
  identityId: string;
  identityCode: string;
}

export function writeOffSeedLink(seed: WriteOffSeed) {
  return { to: `${WRITE_OFF_PATH}?panel=${NEW_PANEL}`, state: { [PANEL_DATA]: seed } };
}

const isId = (v: unknown): v is string => typeof v === "string" && UUID_PATTERN.test(v);
const isText = (v: unknown): v is string => typeof v === "string" && v !== "";

/** The form a history state fills in, or null for anything that is not a whole seed. */
export function writeOffSeedDraft(state: unknown): WriteOffDraft | null {
  if (typeof state !== "object" || state === null) return null;
  const held = (state as Record<string, unknown>)[PANEL_DATA];
  if (typeof held !== "object" || held === null) return null;
  const { storeId, productId, productName, identityId, identityCode } = held as Record<
    string,
    unknown
  >;
  if (!isId(storeId) || !isId(productId) || !isId(identityId)) return null;
  if (!isText(productName) || !isText(identityCode)) return null;
  const added = newLine(1, { productId, name: productName }, "batch");
  const line = { ...added, identityId, identityCode };
  return { ...EMPTY_DRAFT, storeId, lines: [line], nextId: 2 };
}
