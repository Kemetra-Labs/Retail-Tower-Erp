import { useOverviewSession } from "@/attention/useOverviewPanels";
import { type MessageKey, useT } from "@/i18n";
import type { ShipmentTransfer } from "@/lib/inventory-queries";
import {
  type TransferAction,
  actionsFor,
  canWriteTransfers,
} from "@/stock-core/transferWriteLogic";
import { useTransferActionWrites } from "@/stock-core/useTransferWrites";
import { requestPath } from "@/stock-core/writeOffLogic";
import { useMemo } from "react";
import { Link } from "react-router";
import { useShell } from "../frame/context";
import { Ic } from "../icons";
import { SavedToast, useToast } from "../panel/Toast";
import { usePanelDraft } from "../panel/draft";
import { useFocusAfterMove } from "../panel/useFocusAfterMove";
import { useOpenCreated } from "../panel/useOpenCreated";
import { usePanel } from "../panel/usePanel";
import { Panel } from "../today/parts";
import { Button } from "../ui";
import { TransferActionSheet, type TransferNames } from "./TransferActionSheet";
import type { StockCopy } from "./copy";
import { StillInDoubt } from "./transferParts";
import { actionOfPanel, actionPanel } from "./transfersLogic";

/**
 * RT-1756 (W3b) a Transfer's lifecycle actions on its record page: the ones its state offers the
 * caller's role (`actionsFor`, a navigation convenience; the API decides), each in its own Sheet.
 * The page holds the writes, so a held key survives the sheet (Back, then the restored draft).
 * After a recorded action the Transfer is read again (nothing is edited locally) and focus goes to
 * the actions heading, since the button that opened the sheet is usually gone. RTV-46: a short-close
 * that needs a second person opens its request, which says who may approve it.
 */

const ACTIONS_H = "d-transfer-actions-h";

const OPENERS: Readonly<Record<TransferAction, { label: MessageKey; quiet?: true }>> = {
  approve: { label: "transfers.approve.open" },
  dispatch: { label: "transfers.dispatch.open" },
  receive: { label: "transfers.receive.open" },
  close: { label: "transfers.close.open" },
  shortClose: { label: "transfers.shortClose.open", quiet: true },
  cancel: { label: "transfers.cancel.open", quiet: true },
};

const openerId = (action: TransferAction) => `d-transfer-${action}`;

export function TransferActions({
  s,
  transfer,
  names,
}: Readonly<{
  s: StockCopy;
  transfer: ShipmentTransfer;
  names: TransferNames;
}>): React.JSX.Element {
  const t = useT();
  const scope = useOverviewSession();
  // The caller's own stores: a list of the shop's stores names ones they cannot reach.
  const mine = useShell().adapter.useStores().rows;
  const atDestination = mine.some((store) => store.id === transfer.destinationStoreId);
  const actions = actionsFor(transfer.state, scope.role, atDestination);
  // A sheet stays while its Transfer moves on, to show the conflict (W3b-2); the role still gates.
  const shows = (v: string) => actionOfPanel(v) !== null && canWriteTransfers(scope.role);
  const focus = useMemo(
    () =>
      Object.fromEntries(
        (Object.keys(OPENERS) as TransferAction[]).map((a) => [
          actionPanel(a),
          { opener: openerId(a), fallback: ACTIONS_H },
        ]),
      ),
    [],
  );
  const panel = usePanel(focus, shows);
  const draft = usePanelDraft(panel, shows);
  const writes = useTransferActionWrites(transfer.id);
  const toast = useToast();
  const openRequest = useOpenCreated(actionPanel("shortClose"));
  useFocusAfterMove(transfer.state, ACTIONS_H);
  const open = actionOfPanel(panel.panel);
  return (
    <Panel id={ACTIONS_H} title={t("transfers.actions.title")}>
      <div className="d-count-body">
        {actions.length > 0 ? (
          <div className="d-transfer-actions">
            {actions.map((action) => (
              <Button
                key={action}
                id={openerId(action)}
                variant={OPENERS[action].quiet ? "danger" : "primary"}
                disabled={writes.pending}
                onClick={() => panel.open(actionPanel(action))}
              >
                {t(OPENERS[action].label)}
              </Button>
            ))}
          </div>
        ) : null}
        {/* Every action has its own write; only a receipt can really be recorded twice. */}
        <StillInDoubt write={writes.receive} />
        <p className="d-muted">{s.transferActionsClassic}</p>
        <p>
          <Link className="d-btn d-btn--sm" to="/inventory/transfers">
            {s.openClassicTransfers}
            <Ic name="arrow" size="sm" flip />
          </Link>
        </p>
      </div>
      {open && shows(panel.panel ?? "") ? (
        <TransferActionSheet
          key={open}
          action={open}
          transfer={transfer}
          writes={writes}
          names={names}
          draft={draft}
          panel={actionPanel(open)}
          onClose={panel.close}
          offered={actions}
          onDone={(waiting) => {
            if (waiting) {
              openRequest(requestPath(waiting.storeId, waiting.id));
              return;
            }
            toast.note(t("transfers.recorded"));
            panel.close();
          }}
        />
      ) : null}
      <SavedToast note={toast.toast} onDone={toast.clear} />
    </Panel>
  );
}
