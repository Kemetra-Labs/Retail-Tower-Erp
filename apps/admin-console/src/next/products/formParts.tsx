import type { MessageKey } from "@/i18n";
import type { CatalogProductDetail } from "@/lib/catalog-queries";
import { useState } from "react";
import type { WriteNotice } from "../panel/WriteNotice";

// RT-1741 what only the product page's forms share: Reload after a stale write. The other form
// parts live in `next/panel/formParts.tsx` (RT-1752).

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
