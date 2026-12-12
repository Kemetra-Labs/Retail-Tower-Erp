import {
  MAX_PICKER_QUERY_LENGTH,
  pickerErrorKey,
  validatePickerQuery,
} from "@/catalog-core/productPickerLogic";
import { pickerQueryKeys, useProductPicker } from "@/catalog-core/useProductPicker";
import { type MessageKey, useT } from "@/i18n";
import type { CatalogProduct } from "@/lib/catalog-queries";
import type { ReviewQueueItem } from "@/lib/unknown-items-queries";
import { useRateLimit } from "@/lib/useRateLimit";
import { useUnknownItemLink } from "@/lib/useUnknownItemQueries";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Sheet } from "../panel/Sheet";
import { WriteNoticeLine } from "../panel/WriteNotice";
import { Button } from "../ui";
import type { ProductsCopy } from "./copy";
import { type Failure, FailureOf, Identifier, typeLabel } from "./unmatchedParts";

/**
 * RT-1742 (S4) link an unmatched barcode to an existing product: a sheet with a search of ACTIVE
 * products (the shared picker query: no price, no store), then a confirm that names the barcode and
 * the chosen product. The product id sent comes only from a chosen result, never from typed text.
 * A refusal stays in the sheet: `alias_conflict` never names the other product; `target_unavailable`
 * clears the choice and reads the list again; `already_reconciled` closes the sheet and the
 * inspector reads the entry again. While the link is in flight the sheet cannot be closed.
 */
interface Props {
  c: ProductsCopy;
  item: ReviewQueueItem;
  tenantId: string | null;
  onClose: () => void;
  onLinked: () => void;
  onSettled: () => void;
}

function Results({
  c,
  tenantId,
  applied,
  onChoose,
}: Readonly<{
  c: ProductsCopy;
  tenantId: string | null;
  applied: string;
  onChoose: (p: CatalogProduct) => void;
}>) {
  const t = useT();
  const picker = useProductPicker(tenantId, applied);
  if (picker.isLoading) return <output className="d-muted">{t("catalog.picker.loading")}</output>;
  if (picker.error) {
    return (
      <WriteNoticeLine
        notice={{
          kind: "render",
          render: {
            kind: "banner",
            messageKey: pickerErrorKey(picker.error.kind),
            requestId: picker.error.requestId,
          },
        }}
        action={
          <button type="button" className="d-btn d-btn--sm" onClick={picker.retry}>
            {c.retry}
          </button>
        }
      />
    );
  }
  if (picker.products.length === 0) {
    return (
      <p className="d-muted">
        {t(applied === "" ? "catalog.picker.emptyAll" : "catalog.picker.empty")}
      </p>
    );
  }
  return (
    <>
      <ul className="d-prod-picks" aria-label={t("catalog.picker.list")}>
        {picker.products.map((p) => (
          <li key={p.productId}>
            <button type="button" className="d-prod-pick" onClick={() => onChoose(p)}>
              <bdi dir="auto" className="em">
                {p.name}
              </bdi>
              <span className="d-muted">
                {p.primarySku ? (
                  <>
                    {t("catalog.picker.sku")} <Identifier value={p.primarySku} />{" "}
                  </>
                ) : null}
                {p.primaryBarcode ? (
                  <>
                    {t("catalog.picker.barcode")} <Identifier value={p.primaryBarcode} />
                  </>
                ) : null}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <output className="d-muted d-prod-note">
        {t("catalog.picker.count", { count: picker.products.length })}
      </output>
      {picker.hasMore ? <p className="d-muted d-prod-note">{t("catalog.picker.more")}</p> : null}
    </>
  );
}

function Search({
  applied,
  onSearch,
}: Readonly<{ applied: string; onSearch: (q: string) => void }>) {
  const t = useT();
  const [error, setError] = useState<MessageKey | undefined>();
  return (
    <form
      className="d-prod-search"
      // A product search is not unsaved work: closing the panel must not ask to discard it (RT-1809).
      data-dirty-guard="off"
      onSubmit={(e) => {
        e.preventDefault();
        const v = new FormData(e.currentTarget).get("q");
        const q = typeof v === "string" ? v : "";
        const found = validatePickerQuery(q);
        setError(found);
        // Sent verbatim: an exact code keeps its leading zeros and every space.
        if (!found) onSearch(q);
      }}
    >
      <label className="d-input d-input--search">
        <span className="d-sr">{t("catalog.picker.search")}</span>
        <input
          name="q"
          type="search"
          dir="auto"
          autoComplete="off"
          maxLength={MAX_PICKER_QUERY_LENGTH}
          // Back from the confirm step, the field shows the search its results came from.
          defaultValue={applied}
          placeholder={t("catalog.picker.search")}
          aria-invalid={error ? true : undefined}
          data-sheet-first=""
        />
      </label>
      <button type="submit" className="d-btn d-btn--sm">
        {t("catalog.picker.submit")}
      </button>
      {error ? (
        <p className="d-crit d-prod-note" role="alert">
          {t(error)}
        </p>
      ) : null}
    </form>
  );
}

export function LinkSheet({ c, item, tenantId, onClose, onLinked, onSettled }: Readonly<Props>) {
  const t = useT();
  const qc = useQueryClient();
  const link = useUnknownItemLink(tenantId);
  const waiting = useRateLimit().active;
  const [chosen, setChosen] = useState<CatalogProduct | null>(null);
  const [applied, setApplied] = useState("");
  const stepRef = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  // A step swap unmounts the button that was pressed: focus moves to the new step, not <body>.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the step change itself is the trigger.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const box = stepRef.current;
    (box?.querySelector<HTMLElement>("[data-sheet-first]") ?? box)?.focus();
  }, [chosen]);
  const [failure, setFailure] = useState<Failure | null>(null);
  const busy = link.isPending;

  async function confirm(): Promise<void> {
    if (!chosen || busy || waiting) return;
    setFailure(null);
    try {
      const res = await link.mutateAsync({ id: item.id, productId: chosen.productId });
      if (res.ok) return onLinked();
      if (res.render.kind === "already-reconciled") return onSettled();
      if (res.render.kind === "target-unavailable") {
        // The product the list showed is retired or off now: choose again from a fresh list.
        setChosen(null);
        qc.removeQueries({ queryKey: pickerQueryKeys.all(tenantId) });
      }
      setFailure({ kind: "render", render: res.render });
    } catch {
      setFailure({ kind: "server" });
    }
  }

  const footer = chosen ? (
    <>
      <Button
        variant="primary"
        onClick={() => void confirm()}
        disabled={busy || waiting}
        aria-busy={busy || undefined}
      >
        {t("unknownItems.link.confirm.action")}
      </Button>
      <Button onClick={() => setChosen(null)} disabled={busy}>
        {t("unknownItems.link.change")}
      </Button>
      <Button variant="quiet" onClick={onClose} disabled={busy}>
        {c.cancel}
      </Button>
    </>
  ) : (
    <Button variant="quiet" onClick={onClose}>
      {c.cancel}
    </Button>
  );

  return (
    <Sheet
      title={t("unknownItems.link.legend")}
      productName={`${typeLabel(t, item.identifier_type)} ⁦${item.identifier_value}⁩`}
      closeLabel={c.close}
      initialFocus="[data-sheet-first]"
      // A link in flight is held: the sheet stays until it answers.
      onClose={() => !busy && onClose()}
      footer={footer}
    >
      <div className="d-stack" ref={stepRef} tabIndex={-1}>
        <FailureOf failure={failure} />
        {chosen ? (
          <p>
            {t.rich("unknownItems.link.confirm.prompt", {
              identifier: <Identifier value={item.identifier_value} />,
              product: <strong dir="auto">{chosen.name}</strong>,
            })}
          </p>
        ) : (
          <>
            <p className="d-muted d-prod-note">{t("unknownItems.link.lead")}</p>
            <Search applied={applied} onSearch={setApplied} />
            <Results
              c={c}
              tenantId={tenantId}
              applied={applied}
              onChoose={(p) => {
                setFailure(null);
                setChosen(p);
              }}
            />
          </>
        )}
      </div>
    </Sheet>
  );
}
