/**
 * RTV-147: what an answer of the Connector means for one product. Pure: no database, no clock.
 *
 * The Connector reports facts (`erpnext-connector/item-setup-feed.yaml` 1.0.0-draft); the decision is here:
 *   - an Item with the product's own reference is linked at once only when the product was in an approved `create`
 *     request, in the name of the person who approved it. Without such a request it is only suggested;
 *   - one Item found by barcode or SKU is suggested, and a person confirms it. A match by name never is;
 *   - an Item that another product holds, that cannot be sold from stock, or that tracks batches or expiry differently
 *     is neither linked nor suggested.
 */
import { isPieceUnit, isSameSaleUnit, pieceUnitNames } from "@data-pulse-2/db";

import type { ItemFacts, LineResult } from "./dto/item-setup-report.dto";

/** A product as it is offered, and as it is compared later. Built in SQL (`item-setup.store.ts`). */
export interface OfferedProduct {
  readonly name: string;
  readonly identifiers: readonly { readonly type: "barcode" | "sku"; readonly value: string; readonly tenantWide: boolean }[];
  readonly trackingMode: "none" | "batch";
  readonly expiryRequired: boolean;
  /** The recorded stock units, or the one a person chose when there is no stock record; empty when nobody did. */
  readonly units: readonly string[];
}

/** One line of a stored request. */
export interface OfferedLine {
  readonly productRef: string;
  readonly product: OfferedProduct;
  /** Only in a `create` request. */
  readonly itemCode?: string;
}

/** Why a product waits for a person. The first eight come from the Connector. */
export const HELD_REASONS = [
  "unit_not_listed",
  "unit_ambiguous",
  "no_item_group",
  "item_group_has_tax",
  "batches_not_enabled",
  "barcode_not_accepted",
  "item_code_taken",
  "refused_by_erpnext",
  "several_matches",
  "name_match_only",
  "barcode_other_unit",
  "item_linked_elsewhere",
  "item_not_usable",
  "tracking_differs",
  "unit_changed",
] as const;
/** The rest are read from the product and its links, never stored. */
export const DERIVED_REASONS = ["unit_unknown", "units_differ", "too_many_codes", "serial_tracked", "link_retired", "tracking_changed"] as const;
export type HeldReason = (typeof HELD_REASONS)[number];
export type NeedsDecisionReason = HeldReason | (typeof DERIVED_REASONS)[number];

/** What a person is shown about an Item that was found. */
export interface FoundItem {
  readonly itemCode: string;
  readonly itemName: string;
  readonly matchedBy: readonly ("reference" | "barcode" | "sku" | "name")[];
}

export type Verdict =
  | {
      readonly outcome: "link";
      readonly itemCode: string;
      readonly source: "barcode" | "item_code" | "created";
      readonly confirmedBy: string | null;
      readonly found: readonly FoundItem[];
    }
  | { readonly outcome: "held"; readonly reason: HeldReason; readonly found: readonly FoundItem[] }
  | { readonly outcome: "none" }
  | { readonly outcome: "not_reached" };

/** The approved request to create this product's Item: the reported one, or for a look the newest. */
export interface Creation {
  readonly approvedBy: string;
  readonly product: OfferedProduct;
}

type LinkedElsewhere = (itemCode: string) => boolean;
type Candidate = Extract<LineResult, { result: "candidates" }>["candidates"][number];

/** The unit of a product, with the other names of the same unit; null when it has none or really different ones. */
export function lineUnit(units: readonly string[]): { readonly name: string; readonly sameAs: readonly string[] } | null {
  const name = units[0];
  if (name === undefined || !units.every((u) => isSameSaleUnit(u, name))) return null;
  if (!isPieceUnit(name)) return { name, sameAs: [] };
  return { name, sameAs: [...new Set([...units, ...pieceUnitNames()])].filter((u) => u !== name) };
}

/** Why an Item cannot be this product's, or null. */
function unfit(item: ItemFacts, product: OfferedProduct): HeldReason | null {
  if (item.disabled || !item.isStockItem || item.isTemplate || item.isFixedAsset) return "item_not_usable";
  const batch = product.trackingMode === "batch";
  if (item.hasSerialNo || item.hasBatchNo !== batch || (batch && item.hasExpiryDate !== product.expiryRequired)) {
    return "tracking_differs";
  }
  return null;
}

/** A unit that is unclear now counts as changed: a person decides. */
function unitChanged(created: OfferedProduct, now: OfferedProduct): boolean {
  const before = lineUnit(created.units);
  const after = lineUnit(now.units);
  return before !== null && (after === null || !isSameSaleUnit(before.name, after.name));
}

/**
 * The meaning of one result. `linkedElsewhere` tells whether another product holds an Item code; `creation` is the
 * approved request to create this product's Item, or null.
 */
export function judge(
  result: LineResult,
  product: OfferedProduct,
  creation: Creation | null,
  linkedElsewhere: LinkedElsewhere,
): Verdict {
  if (result.result === "none" || result.result === "not_reached") return { outcome: result.result };
  if (result.result === "held") return { outcome: "held", reason: result.reason, found: [] };
  if (result.result === "own_item") return judgeOwnItem(result.item, product, creation, linkedElsewhere);
  return judgeCandidates(result.candidates, product, linkedElsewhere);
}

/** An Item that carries this product's reference. */
function judgeOwnItem(item: ItemFacts, product: OfferedProduct, creation: Creation | null, linkedElsewhere: LinkedElsewhere): Verdict {
  const found: FoundItem[] = [{ itemCode: item.itemCode, itemName: item.itemName, matchedBy: ["reference"] }];
  const reason: HeldReason | null = linkedElsewhere(item.itemCode)
    ? "item_linked_elsewhere"
    : (unfit(item, product) ?? (creation !== null && unitChanged(creation.product, product) ? "unit_changed" : null));
  if (reason !== null) return { outcome: "held", reason, found };
  return { outcome: "link", itemCode: item.itemCode, source: "created", confirmedBy: creation?.approvedBy ?? null, found };
}

/** Items found by barcode, SKU or name: one clear match is suggested, never confirmed. */
function judgeCandidates(candidates: readonly Candidate[], product: OfferedProduct, linkedElsewhere: LinkedElsewhere): Verdict {
  const found = candidates.map(({ item, matchedBy }) => ({ itemCode: item.itemCode, itemName: item.itemName, matchedBy }));
  const held = (reason: HeldReason): Verdict => ({ outcome: "held", reason, found });
  const strong = candidates.filter((c) => c.matchedBy.includes("barcode") || c.matchedBy.includes("sku"));
  const match = strong[0];
  if (match === undefined) return held("name_match_only");
  if (strong.length > 1) return held("several_matches");
  // Found by reference or barcode, but it carries another product's reference: it is that product's Item.
  if (match.item.itemProductRef !== null || linkedElsewhere(match.item.itemCode)) return held("item_linked_elsewhere");
  const reason = unfit(match.item, product);
  if (reason !== null) return held(reason);
  if (!match.matchedBy.includes("sku") && match.barcodeUnit !== undefined && match.barcodeUnit !== match.item.stockUnit) {
    return held("barcode_other_unit");
  }
  const source = match.matchedBy.includes("barcode") ? "barcode" : "item_code";
  return { outcome: "link", itemCode: match.item.itemCode, source, confirmedBy: null, found };
}

/**
 * RTV-149: what an answer to a request to create means for a product whose Item is already linked (`linkedCode`), after
 * ERPNext went back to an older copy. `linked`: the Item is there and can be sold as this product. Null: not reached, so
 * it is asked about again. Another product linked to the same code does not count against it: the link is not changed.
 */
export function judgeAgain(
  result: LineResult,
  verdict: Verdict,
  product: OfferedProduct,
  linkedCode: string,
): { readonly outcome: "linked"; readonly reason: null } | { readonly outcome: "held"; readonly reason: HeldReason } | null {
  const linked = { outcome: "linked", reason: null } as const;
  const held = (reason: HeldReason) => ({ outcome: "held", reason }) as const;
  const isLinkedCode = (code: string): boolean => code.toLowerCase() === linkedCode.toLowerCase();
  const fits = (item: ItemFacts) => {
    const reason = unfit(item, product);
    return reason === null ? linked : held(reason);
  };
  if (result.result === "none" || result.result === "not_reached") return null;
  // The code is there, only without the product's reference. ERPNext sends nothing else about it.
  if (result.result === "held") return result.reason === "item_code_taken" ? linked : held(result.reason);
  if (result.result === "own_item") return isLinkedCode(result.item.itemCode) ? fits(result.item) : held("item_code_taken");
  const same = result.candidates.find((c) => isLinkedCode(c.item.itemCode));
  if (same !== undefined) {
    // It carries another product's reference (its own would have made it `own_item`).
    return same.item.itemProductRef === null ? fits(same.item) : held("item_linked_elsewhere");
  }
  // Another Item was found: ERPNext cannot make this one until a person settles it.
  return verdict.outcome === "held" ? held(verdict.reason) : held("item_code_taken");
}
