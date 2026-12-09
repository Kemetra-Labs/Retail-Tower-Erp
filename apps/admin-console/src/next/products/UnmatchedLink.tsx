import { pickerErrorKey, validatePickerQuery } from "@/catalog-core/productPickerLogic";
import { pickerQueryKeys, useProductPicker } from "@/catalog-core/useProductPicker";
import { useT } from "@/i18n";
import type { CatalogProduct } from "@/lib/catalog-queries";
import type { ReviewQueueItem, UnknownItemErrorRender } from "@/lib/unknown-items-queries";
import { useRateLimit } from "@/lib/useRateLimit";
import { useUnknownItemLink } from "@/lib/useUnknownItemQueries";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Sheet } from "./Sheet";
import type { UnmatchedCopy } from "./unmatchedCopy";
import { UnmatchedNotice } from "./unmatchedParts";

/**
 * RT-1742 (S4) link a pending code to an existing product. The product id comes only from the
 * shared picker's answer (active products, no store view), never from typed text. One
 * `POST …/{id}/link` on confirm, not keyed (the contract documents no key). A refusal keeps the
 * sheet open with the shared unknown-items words (the other product is never named); a code
 * resolved meanwhile closes it and the inspector shows the current state.
 */
interface Props {
  c: UnmatchedCopy;
  item: ReviewQueueItem;
  tenantId: string | null;
  onClose: () => void;
  onLinked: () => void;
  onResolvedMeanwhile: () => void;
}

function Options({
  c,
  q,
  tenantId,
  chosen,
  choose,
}: Readonly<{
  c: UnmatchedCopy;
  q: string;
  tenantId: string | null;
  chosen: CatalogProduct | null;
  choose: (p: CatalogProduct) => void;
}>) {
  const t = useT();
  const picker = useProductPicker(tenantId, q);
  if (picker.isLoading) return <p className="d-muted">{c.pickerLoading}</p>;
  if (picker.error) {
    return (
      <div className="d-linebanner d-linebanner--warn" role="alert">
        <span className="sp">{t(pickerErrorKey(picker.error.kind))}</span>
        <button type="button" className="d-btn d-btn--sm" onClick={picker.retry}>
          {c.retry}
        </button>
      </div>
    );
  }
  if (picker.products.length === 0) return <p className="d-muted">{c.pickerEmpty}</p>;
  return (
    <fieldset className="d-unm-options">
      <legend className="d-sr">{c.linkTitle}</legend>
      {picker.products.map((p) => (
        <label key={p.productId} className="d-unm-option">
          <input
            type="radio"
            name="unm-product"
            value={p.productId}
            checked={chosen?.productId === p.productId}
            onChange={() => choose(p)}
          />
          <span>
            <bdi dir="auto">{p.name}</bdi>
            {p.primarySku ? (
              <bdi dir="ltr" className="d-mono d-muted">
                {p.primarySku}
              </bdi>
            ) : null}
          </span>
        </label>
      ))}
      {picker.hasMore ? <p className="d-muted">{c.pickerMore}</p> : null}
    </fieldset>
  );
}

function Search({
  c,
  q,
  onSearch,
}: Readonly<{ c: UnmatchedCopy; q: string; onSearch: (q: string) => void }>) {
  const t = useT();
  const [text, setText] = useState(q);
  const invalid = validatePickerQuery(text);
  return (
    <form
      className="d-prod-search"
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid) onSearch(text);
      }}
    >
      <label className="d-input d-input--search">
        <span className="d-sr">{c.pickerSearch}</span>
        <input
          type="search"
          value={text}
          placeholder={c.pickerSearch}
          dir="auto"
          aria-invalid={invalid ? true : undefined}
          onChange={(e) => setText(e.target.value)}
          data-unm-search=""
        />
      </label>
      <button type="submit" className="d-btn d-btn--sm" disabled={Boolean(invalid)}>
        {c.pickerGo}
      </button>
      {invalid ? (
        <p className="d-muted" role="alert">
          {t(invalid)}
        </p>
      ) : null}
    </form>
  );
}

export function UnmatchedLink(p: Readonly<Props>): React.JSX.Element {
  const { c, item } = p;
  const link = useUnknownItemLink(p.tenantId);
  const qc = useQueryClient();
  const waiting = useRateLimit().active;
  const [q, setQ] = useState("");
  const [chosen, setChosen] = useState<CatalogProduct | null>(null);
  const [refusal, setRefusal] = useState<UnknownItemErrorRender | null>(null);

  const confirm = () => {
    if (!chosen) return;
    setRefusal(null);
    link.mutate(
      { id: item.id, productId: chosen.productId },
      {
        onSuccess: (res) => {
          if (res.ok) p.onLinked();
          else if (res.render.kind === "already-reconciled") p.onResolvedMeanwhile();
          else {
            setRefusal(res.render);
            if (res.render.kind === "target-unavailable") {
              // The chosen product is retired or off: choose again from a fresh list.
              setChosen(null);
              void qc.invalidateQueries({ queryKey: pickerQueryKeys.all(p.tenantId) });
            }
          }
        },
      },
    );
  };

  return (
    <Sheet
      title={c.linkTitle}
      productName={item.identifier_value}
      closeLabel={c.close}
      initialFocus="[data-unm-search]"
      onClose={p.onClose}
      footer={
        <>
          <button type="button" className="d-btn" onClick={p.onClose}>
            {c.cancel}
          </button>
          <button
            type="button"
            className="d-btn d-btn--primary"
            onClick={confirm}
            disabled={!chosen || link.isPending || waiting}
            aria-busy={link.isPending || undefined}
          >
            {c.linkConfirm}
          </button>
        </>
      }
    >
      <p className="d-muted">{c.linkLead}</p>
      {refusal ? <UnmatchedNotice render={refusal} /> : null}
      <Search
        c={c}
        q={q}
        onSearch={(next) => {
          setQ(next);
          setChosen(null);
        }}
      />
      <Options c={c} q={q} tenantId={p.tenantId} chosen={chosen} choose={setChosen} />
      {chosen ? (
        <output className="d-prod-note">
          <bdi dir="auto">{c.pickerChosen(chosen.name)}</bdi>
        </output>
      ) : null}
    </Sheet>
  );
}
