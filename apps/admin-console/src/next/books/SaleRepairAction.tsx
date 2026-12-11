import { OVERVIEW_KEY } from "@/attention/usePanelQuery";
import { useT } from "@/i18n";
import { type RepairOutcome, keepsKey, syncStatusView } from "@/sales-core/saleSyncLogic";
import { useRepairSale } from "@/sales-core/useSaleSync";
import type { SaleScope } from "@/sales-core/useSales";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "../ui";
import {
  OutcomeLine,
  type Shown,
  WriteDialog,
  refusalShown,
  useFocusHeadingWhenLost,
} from "./Writes";
import type { BooksCopy } from "./copy";

/**
 * RT-1786 (Books W1) "Request sync repair" on one NEEDS_REPAIR sale (`consoleRepairSaleSync`, the
 * classic RT-726 write through `useRepairSale`): offered only while the server's status is
 * repairable, asked first in a dialog that names the sale, never sent on its own, never retried by
 * the console, no "repair all". The answer is the server's: a 200 shows the status it returned.
 */

const HEADING = "d-books-act-h";

/** As the classic quarantine rule: after these nothing more can be sent from the dialog. */
const FINAL = new Set<RepairOutcome["kind"]>(["repaired", "conflict", "not-found"]);

function shownOf(c: BooksCopy, t: ReturnType<typeof useT>, outcome: RepairOutcome): Shown {
  if (outcome.kind === "repaired") {
    const status = t(syncStatusView(outcome.status.syncStatus).labelKey);
    return { tone: "ok", text: t("saleSync.repair.success", { status }) };
  }
  return refusalShown(c, t, outcome);
}

export function SaleRepairAction({
  c,
  scope,
  saleRef,
  externalId,
  repairable,
}: Readonly<{
  c: BooksCopy;
  scope: SaleScope;
  saleRef: string;
  externalId: string;
  /** The server's status allows a repair (`isRepairable`). */
  repairable: boolean;
}>): React.JSX.Element | null {
  const t = useT();
  const queryClient = useQueryClient();
  const repair = useRepairSale({ scope, saleRef });
  const [asking, setAsking] = useState(false);
  useFocusHeadingWhenLost(asking, HEADING);
  const { outcome } = repair;
  const shown = outcome ? shownOf(c, t, outcome) : undefined;
  const finished = outcome ? FINAL.has(outcome.kind) : false;
  const again = outcome ? keepsKey(outcome) : false;
  // A dialog stays up while it is open, even when a re-read meanwhile says the sale is done.
  if (!repairable && !shown && !asking) return null;
  return (
    <section aria-labelledby={HEADING} className="d-books-actions">
      <h3 id={HEADING} className="d-h3" tabIndex={-1}>
        {c.actionsTitle}
      </h3>
      {shown && !asking ? <OutcomeLine shown={shown} /> : null}
      {repairable ? (
        <>
          <p className="d-muted">{t("saleSync.repair.explain")}</p>
          <Button
            onClick={() => {
              // An answered outcome is cleared for a new ask; an unconfirmed one stays, so the
              // dialog says so and offers "Confirm again" with the same key.
              if (!again) repair.reset();
              setAsking(true);
            }}
          >
            {t("saleSync.repair.action")}
          </Button>
        </>
      ) : null}
      {asking ? (
        <WriteDialog
          c={c}
          words={{
            title: t("saleSync.repair.title"),
            confirm: t("saleSync.repair.confirm"),
            cancel: t("common.cancel"),
          }}
          pending={repair.pending}
          shown={shown}
          again={again}
          finished={finished}
          onConfirm={() =>
            // Today's "needs repair" row reads it too: marked stale when the answer settles, even
            // if the operator has left Books meanwhile.
            void repair
              .repair()
              .then(() => queryClient.invalidateQueries({ queryKey: OVERVIEW_KEY }))
          }
          onClose={() => setAsking(false)}
        >
          <p>{c.repairBody(externalId)}</p>
        </WriteDialog>
      ) : null}
    </section>
  );
}
