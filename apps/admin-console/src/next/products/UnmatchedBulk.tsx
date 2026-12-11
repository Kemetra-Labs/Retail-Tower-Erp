import { useT } from "@/i18n";
import { useRateLimit } from "@/lib/useRateLimit";
import type { useUnknownItemBulkDismiss } from "@/lib/useUnknownItemQueries";
import { useState } from "react";
import { ConfirmDialog } from "../ui";
import type { ProductsCopy } from "./copy";
import { BULK_DISMISS_MAX, type BulkCounts, bulkCounts } from "./unmatchedLogic";
import { type Failure, FailureOf } from "./unmatchedParts";

/**
 * RT-1742 (S4) bulk dismiss of the selected pending rows: one confirm that states the consequence,
 * then the keyed `bulk-dismiss` with exactly the selected ids (at most 200; more is refused here and
 * never clamped). Each id's outcome is shown as it is. A failure stays in the dialog; a manual
 * retry of the same selection reuses its key when the last answer was uncertain (5xx, 425).
 */
interface BulkSelection {
  ids: ReadonlySet<string>;
  clear: () => void;
}

export function Outcomes({ c, counts }: Readonly<{ c: ProductsCopy; counts: BulkCounts }>) {
  const t = useT();
  const lines = [
    counts.dismissed > 0
      ? t("unknownItems.bulk.result.dismissed", { count: counts.dismissed })
      : null,
    counts.alreadyReconciled > 0
      ? t("unknownItems.bulk.result.alreadyReconciled", { count: counts.alreadyReconciled })
      : null,
    counts.notFound > 0 ? t("unknownItems.bulk.result.notFound", { count: counts.notFound }) : null,
    counts.unanswered > 0 ? c.uUnanswered(counts.unanswered) : null,
  ].filter((x): x is string => x !== null);
  return (
    <output className="d-linebanner">
      <span className="sp">
        <span className="d-sr">{c.uOutcomes}: </span>
        {lines.join(" ")}
      </span>
    </output>
  );
}

export function BulkBar({
  c,
  selection,
  bulk,
  onCounts,
}: Readonly<{
  c: ProductsCopy;
  selection: BulkSelection;
  bulk: ReturnType<typeof useUnknownItemBulkDismiss>;
  /** The outcome lives with the parent, so it outlives this bar when the dismiss empties the list. */
  onCounts: (counts: BulkCounts | null) => void;
}>): React.JSX.Element {
  const t = useT();
  const waiting = useRateLimit().active;
  const [open, setOpen] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const n = selection.ids.size;
  const over = n > BULK_DISMISS_MAX;

  async function confirm(): Promise<void> {
    if (bulk.isPending || waiting) return;
    setFailure(null);
    try {
      const sent = [...selection.ids];
      const res = await bulk.mutateAsync(sent);
      if (!res.ok) {
        setFailure({ kind: "render", render: res.render });
        return;
      }
      onCounts(bulkCounts(res.value, sent));
      setOpen(false);
      selection.clear();
    } catch {
      setFailure({ kind: "server" });
    }
  }

  return (
    <section className="d-panel d-prod-bulk" aria-label={t("unknownItems.bulk.action")}>
      <p className="d-muted d-prod-note">{c.uSelectNote}</p>
      <div className="d-prod-bulk__row">
        <output className="d-tnum">{c.uSelected(n)}</output>
        {n > 0 ? (
          <button type="button" className="d-btn d-btn--text d-btn--sm" onClick={selection.clear}>
            {c.uClearSelection}
          </button>
        ) : null}
        <button
          type="button"
          className="d-btn d-btn--sm d-btn--destructive"
          disabled={n === 0 || over || waiting}
          onClick={() => {
            onCounts(null);
            setFailure(null);
            setOpen(true);
          }}
        >
          {t("unknownItems.bulk.action")}
        </button>
      </div>
      {over ? (
        <p className="d-crit d-prod-note" role="alert">
          {t("unknownItems.bulk.overLimit", { max: BULK_DISMISS_MAX })}
        </p>
      ) : null}
      {open ? (
        <ConfirmDialog
          title={c.uBulkTitle(n)}
          body={
            <>
              <p>{c.uConsequence}</p>
              <p>{c.uReopenable}</p>
              <FailureOf failure={failure} />
            </>
          }
          confirmLabel={t("unknownItems.bulk.action")}
          cancelLabel={c.cancel}
          destructive
          busy={bulk.isPending}
          confirmDisabled={waiting || n === 0 || over}
          // A dismiss in flight is held: the dialog stays until it answers.
          onCancel={() => !bulk.isPending && setOpen(false)}
          onConfirm={() => void confirm()}
        />
      ) : null}
    </section>
  );
}
