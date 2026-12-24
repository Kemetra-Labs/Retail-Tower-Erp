import type { MessageKey } from "@/i18n";
import type { CatalogProductDetail } from "@/lib/catalog-queries";
import { useState } from "react";
import type { WriteNotice } from "../panel/WriteNotice";
import type { DraftRef } from "../panel/draft";
import type { ProductsCopy } from "./copy";

// RT-1741 what only the product page's forms share: their props and Reload after a stale write. The
// other form parts live in `next/panel/formParts.tsx` (RT-1752).

/** A sheet that changes the product itself: its details, or its price (RTV-124). */
export interface ProductSheetProps {
  c: ProductsCopy;
  product: CatalogProductDetail;
  tenantId: string;
  reload: () => Promise<CatalogProductDetail | undefined>;
  draft: DraftRef;
  /** The panel value the sheet is open under. */
  panel: string;
  /** Close the sheet (the page's panel). */
  onClose: () => void;
  /** Saved: the cache already holds the server's answer. */
  onSaved: () => void;
}

/**
 * Reload after a stale write: read the product again and hand it to `apply` (which merges what was
 * typed). The notice says what came back; a product retired meanwhile locks the form.
 */
export function useReloadWrite(
  reload: () => Promise<CatalogProductDetail | undefined>,
  reloadedKey: MessageKey,
  setNotice: (notice: WriteNotice) => void,
  setLocked: (locked: boolean) => void,
): { reloading: boolean; run: (apply: (fresh: CatalogProductDetail) => void) => Promise<void> } {
  const [reloading, setReloading] = useState(false);
  async function run(apply: (fresh: CatalogProductDetail) => void): Promise<void> {
    setReloading(true);
    const fresh = await reload();
    setReloading(false);
    if (!fresh) {
      setNotice({ kind: "info", messageKey: "catalog.edit.reloadFailed" });
      return;
    }
    apply(fresh);
    const retired = fresh.summary.status === "retired";
    setLocked(retired);
    setNotice(
      retired
        ? { kind: "render", render: { kind: "retired" } }
        : { kind: "info", messageKey: reloadedKey },
    );
  }
  return { reloading, run };
}
