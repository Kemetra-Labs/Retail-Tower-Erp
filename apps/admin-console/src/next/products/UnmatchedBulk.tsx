import { BULK_DISMISS_MAX, type UnknownItemErrorRender } from "@/lib/unknown-items-queries";
import { useUnknownItemBulkDismiss } from "@/lib/useUnknownItemQueries";
import { useState } from "react";
import { ConfirmDialog } from "../ui";
import type { UnmatchedCopy } from "./unmatchedCopy";
import { type BulkSummary, summarizeBulk } from "./unmatchedLogic";
import { UnmatchedNotice } from "./unmatchedParts";

/**
 * RT-1742 (S4) dismiss a selection of pending codes in one keyed `POST …/bulk-dismiss`. More than
 * the contract's 200 is never sent (and never clamped): the action waits until fewer are selected.
 * The answer is shown per outcome (dismissed, already handled, no longer available), never as "all
 * done". A refusal keeps the selection; an uncertain answer keeps the key for the same selection.
 */
interface Props {
  c: UnmatchedCopy;
  tenantId: string | null;
  selectedIds: string[];
  waiting: boolean;
  show: boolean;
  onClear: () => void;
  onWritten: () => void;
  onDone: (text: string) => void;
}

export function UnmatchedBulk(p: Readonly<Props>): React.JSX.Element | null {
  const { c } = p;
  const bulk = useUnknownItemBulkDismiss(p.tenantId);
  const [confirming, setConfirming] = useState(false);
  const [refusal, setRefusal] = useState<UnknownItemErrorRender | null>(null);
  const [summary, setSummary] = useState<BulkSummary | null>(null);
  const n = p.selectedIds.length;
  const over = n > BULK_DISMISS_MAX;

  const run = () => {
    setRefusal(null);
    setSummary(null);
    bulk.mutate(p.selectedIds, {
      onSuccess: (res) => {
        setConfirming(false);
        if (!res.ok) {
          setRefusal(res.render);
          return;
        }
        const s = summarizeBulk(res.value);
        setSummary(s);
        p.onClear();
        p.onWritten();
        p.onDone(c.bulkResult(s));
      },
    });
  };

  if (!p.show || (n === 0 && !refusal && !summary)) return null;
  return (
    <section className="d-panel d-unm-bulk" aria-label={c.bulkDismiss}>
      {n > 0 ? (
        <div className="d-unm-bulk__bar">
          <output className="d-num">{c.selected(n)}</output>
          <span className="sp" />
          <button type="button" className="d-btn d-btn--text d-btn--sm" onClick={p.onClear}>
            {c.clearSelection}
          </button>
          <button
            type="button"
            className="d-btn d-btn--sm"
            onClick={() => setConfirming(true)}
            disabled={over || p.waiting || bulk.isPending}
            aria-busy={bulk.isPending || undefined}
          >
            {c.bulkDismiss}
          </button>
        </div>
      ) : null}
      {over ? (
        <UnmatchedNotice render={{ kind: "info", text: c.overLimit(BULK_DISMISS_MAX) }} />
      ) : null}
      {refusal ? <UnmatchedNotice render={refusal} /> : null}
      {summary ? <UnmatchedNotice render={{ kind: "info", text: c.bulkResult(summary) }} /> : null}
      {confirming && n > 0 && !over ? (
        <ConfirmDialog
          title={c.bulkTitle(n)}
          body={<p>{c.bulkBody}</p>}
          confirmLabel={c.bulkConfirm}
          cancelLabel={c.cancel}
          destructive
          busy={bulk.isPending}
          confirmDisabled={p.waiting}
          onConfirm={run}
          onCancel={() => setConfirming(false)}
        />
      ) : null}
    </section>
  );
}
