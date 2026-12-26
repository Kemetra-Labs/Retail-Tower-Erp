/**
 * RTV-166: fill the pairing form's receipt fields from the chosen store's saved details. Only empty fields, or ones
 * this filled, are written, so what the person typed is never replaced. What it filled is kept with the draft, and
 * taken back as soon as another store is chosen, so one store's details are never issued for another.
 */
import type { IssueDraft, ReceiptField, ReceiptPrefill } from "@/lib/pairingLogic";
import { useStoreReceiptDetails } from "@/lib/store-receipt-details-queries";
import { useEffect, useRef } from "react";

const FIELDS: readonly ReceiptField[] = ["branchName", "branchAddress", "taxRegistrationId"];

type Saved = Partial<Record<ReceiptField, string>> | null | undefined;

/** Each field's new value, where this may write it, and what it then counts as filled. */
function fillFields(values: IssueDraft, saved: Saved) {
  const before = values.prefilled;
  // Filled for this store and then cleared by the person: left empty, also when the draft is restored.
  const cleared = before?.storeId === values.storeId ? before : undefined;
  const next: Partial<IssueDraft> = {};
  const record: ReceiptPrefill = { storeId: values.storeId };
  for (const field of FIELDS) {
    if (values[field] !== "" && values[field] !== before?.[field]) continue;
    const kept = saved && values[field] === "" ? cleared?.[field] : undefined;
    if (kept === undefined) next[field] = saved?.[field] ?? "";
    if (saved) record[field] = kept ?? next[field];
  }
  return { next, record };
}

/**
 * The patch for the chosen store. `saved` is its details, `null` when it has none and `undefined` while the read is
 * loading or failed; then only another store's details are taken back.
 */
function prefillPatch(values: IssueDraft, saved: Saved): Partial<IssueDraft> | null {
  const before = values.prefilled;
  if (saved === undefined && (before === undefined || before.storeId === values.storeId))
    return null;
  const { next, record } = fillFields(values, saved);
  next.prefilled = saved ? record : undefined;
  const changed =
    FIELDS.some((field) => field in next && next[field] !== values[field]) ||
    JSON.stringify(next.prefilled) !== JSON.stringify(before);
  return changed ? next : null;
}

export function useReceiptPrefill(
  values: IssueDraft,
  set: (patch: Partial<IssueDraft>) => void,
): void {
  const read = useStoreReceiptDetails(values.storeId);
  const current = read.data?.kind === "ok" ? read.data.data.current : undefined;
  const latest = useRef({ values, set });
  latest.current = { values, set };
  const { storeId } = values;

  useEffect(() => {
    const patch = prefillPatch({ ...latest.current.values, storeId }, current);
    if (patch) latest.current.set(patch);
  }, [storeId, current]);
}
