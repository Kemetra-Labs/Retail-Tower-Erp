import { OVERVIEW_KEY } from "@/attention/usePanelQuery";
import { type T, useT } from "@/i18n";
import type { QuarantinedSale } from "@/lib/sale-quarantine-queries";
import { useRateLimit } from "@/lib/useRateLimit";
import {
  WRITE_OFF_NOTE_MAX,
  type WriteOffOutcome,
  canWriteOff,
  keepsKey,
  writeOffNoteProblem,
} from "@/sales-core/quarantineLogic";
import {
  type RepairOutcome,
  isFinishedRepair,
  keepsRepairKey,
} from "@/sales-core/quarantineRepairLogic";
import {
  type WriteOffState,
  isFinishedOutcome,
  useRepair,
  useWriteOff,
} from "@/sales-core/useQuarantine";
import type { SaleScope } from "@/sales-core/useSales";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { Sheet } from "../panel/Sheet";
import { usePanel } from "../panel/usePanel";
import type { ScopeStoreRow } from "../types";
import { Button, Field } from "../ui";
import {
  OutcomeLine,
  type Shown,
  WriteDialog,
  refusalShown,
  useFocusHeadingWhenLost,
} from "./Writes";
import type { BooksCopy } from "./copy";
import { Mono, StoreName, Total } from "./parts";

/**
 * RT-1786 (Books W1) what can be done with an open item a till could not send (RT-1312, the
 * classic writes through `useRepair` and `useWriteOff`):
 * - "Record the sale" (`consoleRepairQuarantinedSale`): a dialog that names the store, the till, the
 *   POS reference and the total. The outcome is read from the item the server returns: recorded only
 *   for `captured`, "already recorded" for `already-captured`; a refusal names its reason and the
 *   item stays open.
 * - "Close without recording" (`consoleWriteOffQuarantinedSale`): a Sheet at `?panel=write-off` with
 *   the required reason (1 to 500 characters). The key follows the reason, so an edited reason is a
 *   new attempt and the same reason replays the stored answer.
 * Both are offered only while the item is open; the hooks live here, above the dialog and the
 * Sheet, so a key outlives them (Cancel, Back). The page behind is refreshed by the hooks.
 */

const HEADING = "d-books-act-h";
const WRITE_OFF = "write-off";
const WRITE_OFF_OPENER = "d-books-wo-open";

function repairShown(c: BooksCopy, t: T, outcome: RepairOutcome): Shown {
  if (!("messageKey" in outcome)) {
    const key =
      outcome.kind === "captured"
        ? "saleQuarantine.repair.success.captured"
        : "saleQuarantine.repair.success.alreadyCaptured";
    return { tone: "ok", text: t(key) };
  }
  return refusalShown(c, t, outcome);
}

function writeOffShown(c: BooksCopy, t: T, outcome: WriteOffOutcome): Shown {
  if (outcome.kind === "written-off") {
    return { tone: "ok", text: t("saleQuarantine.writeOff.success") };
  }
  return refusalShown(c, t, outcome);
}

/** The item as the operator knows it: store, till, POS reference and total. */
function ItemFacts({
  c,
  item,
  stores,
}: Readonly<{ c: BooksCopy; item: QuarantinedSale; stores: readonly ScopeStoreRow[] }>) {
  const t = useT();
  return (
    <dl className="d-kv">
      <dt>{t("saleQuarantine.field.store")}</dt>
      <dd>
        <StoreName c={c} stores={stores} id={item.storeId} />
      </dd>
      <dt>{t("saleQuarantine.field.device")}</dt>
      <dd>
        <Mono value={item.deviceId} />
      </dd>
      <dt>{t("saleQuarantine.field.externalId")}</dt>
      <dd>
        <Mono value={item.externalId} />
      </dd>
      <dt>{t("saleQuarantine.field.total")}</dt>
      <dd>
        <Total c={c} item={item} />
      </dd>
    </dl>
  );
}

/** The reason field: required, at most 500 characters, with the count. */
function NoteField({
  c,
  flow,
  tried,
}: Readonly<{ c: BooksCopy; flow: WriteOffState; tried: boolean }>) {
  const t = useT();
  const problem = writeOffNoteProblem(flow.note);
  // "Required" shows once a send was tried; "too long" shows at once.
  const shownProblem = problem && (tried || flow.note.trim() !== "") ? t(problem) : undefined;
  return (
    <Field
      label={t("saleQuarantine.writeOff.note.label")}
      hint={`${t("saleQuarantine.writeOff.note.help")} ${c.noteCount(flow.note.trim().length, WRITE_OFF_NOTE_MAX)}`}
      required
      error={shownProblem}
    >
      {(ids) => (
        <span className="d-input d-prod-textarea">
          <textarea
            id={ids.id}
            aria-describedby={ids.describedBy}
            aria-invalid={ids.invalid || undefined}
            aria-required="true"
            rows={3}
            dir="auto"
            value={flow.note}
            disabled={flow.pending}
            onChange={(e) => flow.setNote(e.target.value)}
          />
        </span>
      )}
    </Field>
  );
}

function WriteOffSheet({
  c,
  item,
  stores,
  flow,
  commit,
  onWrite,
  onClose,
}: Readonly<{
  c: BooksCopy;
  item: QuarantinedSale;
  stores: readonly ScopeStoreRow[];
  flow: WriteOffState;
  /** Sends the write-off (the flow's commit, then Today is marked stale). */
  commit: () => Promise<void>;
  /** The write started or settled: the panel is held while it is in flight. */
  onWrite: (busy: boolean) => void;
  onClose: () => void;
}>) {
  const t = useT();
  const formId = useId();
  const [tried, setTried] = useState(false);
  const waiting = useRateLimit().active;
  const shown = flow.outcome ? writeOffShown(c, t, flow.outcome) : undefined;
  const finished = isFinishedOutcome(flow.outcome);
  const again = flow.outcome ? keepsKey(flow.outcome) : false;
  // Once the answer is final the submit is gone: Close takes focus (initial focus stays fixed, so
  // the Sheet's focus handling is not torn down and set up again).
  useEffect(() => {
    if (finished) document.querySelector<HTMLElement>("[data-books-wo-close]")?.focus();
  }, [finished]);
  const close = () => {
    if (!flow.pending) onClose();
  };
  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (flow.pending || waiting) return;
    setTried(true);
    if (writeOffNoteProblem(flow.note) !== null) {
      document.getElementById(formId)?.querySelector<HTMLElement>("textarea")?.focus();
      return;
    }
    onWrite(true);
    try {
      await commit();
    } finally {
      onWrite(false);
    }
  }
  return (
    <Sheet
      title={t("saleQuarantine.writeOff.dialogTitle")}
      productName={item.externalId}
      closeLabel={c.close}
      initialFocus="textarea"
      onClose={close}
      footer={
        finished ? (
          <Button data-books-wo-close="" onClick={onClose}>
            {c.close}
          </Button>
        ) : (
          <>
            <Button onClick={close} disabled={flow.pending}>
              {t("saleQuarantine.writeOff.cancel")}
            </Button>
            <Button
              type="submit"
              form={formId}
              variant="destructive"
              disabled={flow.pending || waiting}
              aria-busy={flow.pending || undefined}
            >
              {again ? c.confirmAgain : t("saleQuarantine.writeOff.commit")}
            </Button>
          </>
        )
      }
    >
      <p>{c.writeOffBody}</p>
      <ItemFacts c={c} item={item} stores={stores} />
      {shown ? <OutcomeLine shown={shown} /> : null}
      {finished ? null : (
        <form
          id={formId}
          onSubmit={(e) => void onSubmit(e)}
          noValidate
          className="d-prod-editfields"
        >
          <NoteField c={c} flow={flow} tried={tried} />
        </form>
      )}
    </Sheet>
  );
}

/**
 * Today's "refused" row counts open items: after each answer it is marked stale, from the write's
 * own settlement, so it still happens when the operator has left Books meanwhile.
 */
function useSettleThenRefreshToday(): (write: () => Promise<void>) => Promise<void> {
  const queryClient = useQueryClient();
  return async (write) => {
    await write();
    void queryClient.invalidateQueries({ queryKey: OVERVIEW_KEY });
  };
}

export function RefusedActions({
  c,
  scope,
  item,
  stores,
}: Readonly<{
  c: BooksCopy;
  scope: SaleScope;
  item: QuarantinedSale;
  stores: readonly ScopeStoreRow[];
}>): React.JSX.Element | null {
  const t = useT();
  const target = { scope, quarantineRef: item.quarantineRef };
  const repair = useRepair(target);
  const writeOff = useWriteOff(target);
  const panel = usePanel({ [WRITE_OFF]: { opener: WRITE_OFF_OPENER, fallback: HEADING } });
  const [asking, setAsking] = useState(false);
  useFocusHeadingWhenLost(asking, HEADING);
  const open = canWriteOff(item);
  const repairOut = repair.outcome ? repairShown(c, t, repair.outcome) : undefined;
  const repairDone = isFinishedRepair(repair.outcome);
  const repairAgain = repair.outcome ? keepsRepairKey(repair.outcome) : false;
  const settle = useSettleThenRefreshToday();
  // A dialog or Sheet stays up while it is open or its write is in flight, even when a re-read
  // meanwhile says the item is no longer open.
  const sheet =
    panel.panel === WRITE_OFF && (open || writeOff.pending || writeOff.outcome !== undefined);
  if (!open && !repairOut && !writeOff.outcome && !asking && !sheet) return null;
  return (
    <section aria-labelledby={HEADING} className="d-books-actions">
      <h3 id={HEADING} className="d-h3" tabIndex={-1}>
        {c.actionsTitle}
      </h3>
      {repairOut && !asking ? <OutcomeLine shown={repairOut} /> : null}
      {writeOff.outcome && !sheet ? (
        <OutcomeLine shown={writeOffShown(c, t, writeOff.outcome)} />
      ) : null}
      {open ? (
        <>
          <p className="d-muted">{t("saleQuarantine.repair.explain")}</p>
          <div className="d-books-actrow">
            <Button
              variant="primary"
              onClick={() => {
                // An answered outcome is cleared for a new ask; an unconfirmed one stays.
                if (!repairAgain) repair.reset();
                setAsking(true);
              }}
            >
              {t("saleQuarantine.repair.action")}
            </Button>
            <Button
              id={WRITE_OFF_OPENER}
              onClick={() => {
                if (writeOff.outcome && !keepsKey(writeOff.outcome)) writeOff.reset();
                panel.open(WRITE_OFF);
              }}
            >
              {t("saleQuarantine.writeOff.action")}
            </Button>
          </div>
        </>
      ) : null}
      {asking ? (
        <WriteDialog
          c={c}
          words={{
            title: t("saleQuarantine.repair.dialogTitle"),
            confirm: t("saleQuarantine.repair.commit"),
            cancel: t("saleQuarantine.repair.cancel"),
          }}
          pending={repair.pending}
          shown={repairOut}
          again={repairAgain}
          finished={repairDone}
          onConfirm={() => void settle(repair.commit)}
          onClose={() => setAsking(false)}
        >
          <ItemFacts c={c} item={item} stores={stores} />
          <p>{c.recordBody}</p>
        </WriteDialog>
      ) : null}
      {sheet ? (
        <WriteOffSheet
          c={c}
          item={item}
          stores={stores}
          flow={writeOff}
          commit={() => settle(writeOff.commit)}
          // Held while in flight. On settle the hold ends the way usePanel ends a "failed" write
          // for every answer: if Back took the Sheet off meanwhile, its entry is pushed again, so
          // the answer (success too) shows in the Sheet rather than vanishing.
          onWrite={(busy) => panel.hold(WRITE_OFF, busy ? "busy" : "failed")}
          onClose={panel.close}
        />
      ) : null}
    </section>
  );
}
