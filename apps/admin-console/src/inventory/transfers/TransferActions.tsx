/**
 * RT-1515 (PR 2, PR 3) the write actions on one Transfer, in its drawer: approve (a
 * draft; the reservation window is 1, 3 or 7 days from submit, with the
 * resulting date shown first), dispatch (an approved Transfer; the WHOLE
 * approved quantity leaves) and cancel (a draft or approved Transfer; a reason
 * is required). Offered only to the roles the API accepts and only in the
 * states that allow them (a navigation convenience; the API decides).
 *
 * After a recorded write the drawer's reads are invalidated and the Transfer is
 * read again: nothing is edited locally. There is no Undo (no contract).
 */
import { DateTime, type MessageKey, useT } from "@/i18n";
import type { ShipmentTransfer } from "@/lib/inventory-queries";
import {
  DEFAULT_EXPIRY_DAYS,
  EXPIRY_DAYS,
  type ExpiryDays,
  type TransferAction,
  actionsFor,
  buildApproveCommand,
  buildCancelCommand,
  buildDispatchCommand,
  cancelReasonError,
  expiryAt,
  noteError,
} from "@/stock-core/transferWriteLogic";
import type { TransferActionWrites, TransferWrite } from "@/stock-core/useTransferWrites";
import { useState } from "react";
import type { InventoryScope } from "../useInventory";
import { CloseForm, ShortCloseForm } from "./TransferClose";
import { NoteField } from "./TransferNoteField";
import { ReceiveForm } from "./TransferReceive";
import { SubmitRow, WriteNotice } from "./TransferWriteParts";

/** What the drawer says was done; a short-close that waits has changed nothing yet (RTV-46). */
export type TransferNotice = TransferAction | "shortCloseWaiting";

interface FormProps<C> {
  write: TransferWrite<C>;
  onRecorded: () => void;
  onClose: () => void;
}

function ApproveForm({
  write,
  onRecorded,
  onClose,
}: Readonly<FormProps<ReturnType<typeof buildApproveCommand>>>): React.JSX.Element {
  const t = useT();
  const [days, setDays] = useState<ExpiryDays>(DEFAULT_EXPIRY_DAYS);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const { outcome } = await write.submit({ days }, () => buildApproveCommand(days, new Date()));
    if (outcome.kind === "recorded") onRecorded();
  };
  return (
    <form className="surface__form transfers__action-form" onSubmit={submit} noValidate>
      <p className="inventory__note">{t("transfers.approve.intro")}</p>
      <div className="field">
        <label htmlFor="transfer-expiry">{t("transfers.approve.window")}</label>
        <select
          id="transfer-expiry"
          className="input"
          value={days}
          disabled={write.pending}
          onChange={(e) => {
            setDays(Number(e.target.value) as ExpiryDays);
            write.clearRefusal();
          }}
        >
          {EXPIRY_DAYS.map((d) => (
            <option key={d} value={d}>
              {t(`transfers.approve.days.${d}`)}
            </option>
          ))}
        </select>
      </div>
      <p>
        {t.rich("transfers.approve.until", { at: <DateTime value={expiryAt(days, new Date())} /> })}
      </p>
      <WriteNotice outcome={write.outcome} sameRequest={write.holds({ days })} />
      <SubmitRow
        label={t("transfers.approve.submit")}
        sameRequest={write.holds({ days })}
        pending={write.pending}
        outcome={write.outcome}
        onClose={onClose}
      />
    </form>
  );
}

function CancelForm({
  write,
  onRecorded,
  onClose,
}: Readonly<FormProps<ReturnType<typeof buildCancelCommand>>>): React.JSX.Element {
  const t = useT();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<ReturnType<typeof cancelReasonError>>();
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const found = cancelReasonError(reason);
    setError(found);
    if (found) return;
    const { outcome } = await write.submit({ reason: reason.trim() }, () =>
      buildCancelCommand(reason),
    );
    if (outcome.kind === "recorded") onRecorded();
  };
  return (
    <form className="surface__form transfers__action-form" onSubmit={submit} noValidate>
      <p className="inventory__note">{t("transfers.cancel.intro")}</p>
      <NoteField
        id="transfer-cancel-reason"
        label={t("transfers.cancel.reason")}
        value={reason}
        disabled={write.pending}
        error={error}
        onChange={(value) => {
          setReason(value);
          write.clearRefusal();
          // A fixed reason drops its stale error; an empty one is caught again on submit.
          if (error) setError(cancelReasonError(value));
        }}
      />
      <WriteNotice outcome={write.outcome} sameRequest={write.holds({ reason: reason.trim() })} />
      <SubmitRow
        label={t("transfers.cancel.submit")}
        className="btn-destructive"
        sameRequest={write.holds({ reason: reason.trim() })}
        pending={write.pending}
        outcome={write.outcome}
        onClose={onClose}
      />
    </form>
  );
}

function DispatchForm({
  write,
  onRecorded,
  onClose,
}: Readonly<FormProps<ReturnType<typeof buildDispatchCommand>>>): React.JSX.Element {
  const t = useT();
  const [note, setNote] = useState("");
  const [error, setError] = useState<ReturnType<typeof noteError>>();
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const found = noteError(note);
    setError(found);
    if (found) return;
    const { outcome } = await write.submit({ note: note.trim() }, () => buildDispatchCommand(note));
    if (outcome.kind === "recorded") onRecorded();
  };
  return (
    <form className="surface__form transfers__action-form" onSubmit={submit} noValidate>
      <p>{t("transfers.dispatch.confirm")}</p>
      <NoteField
        id="transfer-dispatch-note"
        label={t("transfers.dispatch.note")}
        optional
        value={note}
        disabled={write.pending}
        error={error}
        onChange={(value) => {
          setNote(value);
          write.clearRefusal();
          if (error) setError(noteError(value));
        }}
      />
      <WriteNotice outcome={write.outcome} sameRequest={write.holds({ note: note.trim() })} />
      <SubmitRow
        label={t("transfers.dispatch.submit")}
        sameRequest={write.holds({ note: note.trim() })}
        pending={write.pending}
        outcome={write.outcome}
        onClose={onClose}
      />
    </form>
  );
}

const OPENERS: Record<TransferAction, { label: MessageKey; cls: string }> = {
  approve: { label: "transfers.approve.open", cls: "btn-primary" },
  dispatch: { label: "transfers.dispatch.open", cls: "btn-primary" },
  receive: { label: "transfers.receive.open", cls: "btn-primary" },
  close: { label: "transfers.close.open", cls: "btn-primary" },
  shortClose: { label: "transfers.shortClose.open", cls: "btn-danger-quiet" },
  cancel: { label: "transfers.cancel.open", cls: "btn-danger-quiet" },
};

function ActionForm({
  action,
  scope,
  transfer,
  writes,
  onRecorded,
  onClose,
}: Readonly<{
  action: TransferAction;
  scope: InventoryScope;
  transfer: ShipmentTransfer;
  writes: TransferActionWrites;
  onRecorded: (waiting?: boolean) => void;
  onClose: () => void;
}>): React.JSX.Element {
  const props = { onRecorded: () => onRecorded(), onClose };
  if (action === "approve") return <ApproveForm write={writes.approve} {...props} />;
  if (action === "dispatch") return <DispatchForm write={writes.dispatch} {...props} />;
  if (action === "receive") {
    return <ReceiveForm scope={scope} transfer={transfer} write={writes.receive} {...props} />;
  }
  if (action === "close") return <CloseForm write={writes.close} {...props} />;
  if (action === "shortClose") {
    return (
      <ShortCloseForm
        transfer={transfer}
        write={writes.shortClose}
        onRecorded={onRecorded}
        onClose={onClose}
      />
    );
  }
  return <CancelForm write={writes.cancel} {...props} />;
}

export function TransferActions({
  scope,
  transfer,
  writes,
  onRecorded,
}: Readonly<{
  scope: InventoryScope;
  transfer: ShipmentTransfer;
  writes: TransferActionWrites;
  onRecorded: (notice: TransferNotice) => void;
}>): React.JSX.Element | null {
  const t = useT();
  const [open, setOpen] = useState<TransferAction | null>(null);
  const actions = actionsFor(transfer.state, scope.role);
  if (actions.length === 0) return null;
  const close = () => setOpen(null);
  return (
    <section className="transfers__section" aria-labelledby="transfer-actions">
      <h3 id="transfer-actions" className="transfers__heading">
        {t("transfers.actions.title")}
      </h3>
      <div className="transfers__actions">
        {actions.map((action) => (
          <button
            key={action}
            type="button"
            className={OPENERS[action].cls}
            aria-expanded={open === action}
            disabled={writes.pending}
            onClick={() => setOpen(open === action ? null : action)}
          >
            {t(OPENERS[action].label)}
          </button>
        ))}
      </div>
      {open && actions.includes(open) ? (
        <ActionForm
          key={open}
          action={open}
          scope={scope}
          transfer={transfer}
          writes={writes}
          onClose={close}
          onRecorded={(waiting) => {
            close();
            onRecorded(waiting ? "shortCloseWaiting" : open);
          }}
        />
      ) : null}
    </section>
  );
}
