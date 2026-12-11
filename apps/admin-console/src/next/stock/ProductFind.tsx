import { useProductPicker } from "@/catalog-core/useProductPicker";
import { useT } from "@/i18n";
import { useEffect, useRef, useState } from "react";
import { Mono } from "../panel/Mono";
import { SearchRow } from "../panel/ProductFind";
import type { CountsCopy } from "./countsCopy";

/**
 * RT-1753 (W1) product search for counts. The generic parts (`SearchRow`, `PickerNotice`,
 * `AddResults`) moved to next/panel (RT-1784); this file keeps the count-only find and re-exports
 * them so every Stock import keeps working.
 */
export { AddResults, PickerNotice, SearchRow } from "../panel/ProductFind";

/**
 * One search's answer; mounted afresh per search (keyed by the caller), so a repeated scan of the
 * same code picks again, and a single match is picked once per search, never again on a later
 * re-render (the counter may have chosen another product by hand since).
 */
function FindResults({
  c,
  tenantId,
  q,
  scopeIds,
  selectedId,
  onPick,
}: Readonly<{
  c: CountsCopy;
  tenantId: string;
  q: string;
  scopeIds: ReadonlySet<string>;
  selectedId: string;
  onPick: (productId: string) => void;
}>): React.JSX.Element | null {
  const t = useT();
  const picker = useProductPicker(tenantId, q);
  const matches = picker.products.filter((p) => scopeIds.has(p.productId));
  const only = !picker.isLoading && matches.length === 1 ? matches[0] : undefined;
  const picked = useRef(false);
  const pick = useRef(onPick);
  pick.current = onPick;
  useEffect(() => {
    if (!only || picked.current) return;
    picked.current = true;
    pick.current(only.productId);
  }, [only]);
  if (picker.isLoading) {
    return <output className="d-muted d-count-findnote">{t("common.loading")}</output>;
  }
  if (picker.error) {
    return (
      <p className="d-muted" role="alert">
        {c.findFailed}
      </p>
    );
  }
  if (matches.length === 0) {
    return (
      <output className="d-muted d-count-findnote">
        {picker.hasMore ? `${c.findNotInCount} ${c.moreResults}` : c.findNotInCount}
      </output>
    );
  }
  if (only) {
    // The note stands only while the form still holds the product this search chose.
    return only.productId === selectedId ? (
      <output className="d-muted d-count-findnote">{c.findPicked(only.name)}</output>
    ) : null;
  }
  return (
    <ul className="d-count-findlist" aria-label={c.findMatches}>
      {matches.map((p) => (
        <li key={p.productId}>
          <button type="button" className="d-btn d-btn--sm" onClick={() => onPick(p.productId)}>
            <bdi dir="auto">{p.name}</bdi>
          </button>{" "}
          {p.primarySku ? <Mono value={p.primarySku} /> : null}
        </li>
      ))}
    </ul>
  );
}

/** Capture's find: only products of this session can be chosen (the server refuses others). */
export function CaptureFind({
  c,
  tenantId,
  scopeIds,
  selectedId,
  disabled,
  onPick,
}: Readonly<{
  c: CountsCopy;
  tenantId: string;
  scopeIds: ReadonlySet<string>;
  /** The product the capture form holds now. */
  selectedId: string;
  disabled: boolean;
  onPick: (productId: string) => void;
}>): React.JSX.Element {
  const [search, setSearch] = useState({ q: "", n: 0 });
  return (
    <div className="d-count-search">
      <SearchRow
        label={c.findLabel}
        disabled={disabled}
        clearAfter
        onSearch={(q) => setSearch((s) => ({ q, n: s.n + 1 }))}
      />
      {search.q ? (
        <FindResults
          key={search.n}
          c={c}
          tenantId={tenantId}
          q={search.q}
          scopeIds={scopeIds}
          selectedId={selectedId}
          onPick={onPick}
        />
      ) : null}
    </div>
  );
}
