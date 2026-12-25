import { useOverviewSession } from "@/attention/useOverviewPanels";
import { DateTime, type MessageKey, useT } from "@/i18n";
import type { ShipmentTransfer, StockLocation } from "@/lib/inventory-queries";
import { useRateLimit } from "@/lib/useRateLimit";
import { isUnresolved } from "@/lib/write-attempts";
import type { WriteOffRequest } from "@/lib/write-off-queries";
import { useStockLocations } from "@/stock-core/inventoryRead";
import { inventoryStatusKey, locationKindKey } from "@/stock-core/inventoryReadLogic";
import { transferStateKey } from "@/stock-core/transferLogic";
import {
  DISPOSITIONS,
  type Disposition,
  type ReceiveDraft,
  type ReceiveLineDraft,
  buildCloseCommand,
  buildReceiveCommand,
  buildShortCloseCommand,
  hasReceiveErrors,
  inTransitLines,
  receiveOperatorInput,
  shortCloseReasonError,
  validateReceive,
} from "@/stock-core/transferReceiveLogic";
import {
  DEFAULT_EXPIRY_DAYS,
  EXPIRY_DAYS,
  type ExpiryDays,
  REASON_MAX_LENGTH,
  type TransferAction,
  buildApproveCommand,
  buildCancelCommand,
  buildDispatchCommand,
  cancelReasonError,
  expiryAt,
  noteError,
} from "@/stock-core/transferWriteLogic";
import type { TransferActionWrites, TransferWrite } from "@/stock-core/useTransferWrites";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet, RefSelect } from "../panel/formParts";
import { fmtQty } from "../quantity";
import { ConfirmDialog, Field } from "../ui";
import { ApproveStock } from "./ApproveStock";
import { Mono } from "./countParts";
import { useCountsCopy } from "./countsCopy";
import { ErrorLine, QuantityInput, TransferOutcome, useOpenedWith } from "./transferParts";
import { asksFirst } from "./transfersLogic";

/**
 * RT-1756 (W3b) one lifecycle action of a shipment Transfer, in a Sheet on its record page
 * (`?panel=transfer-<action>`), as the classic drawer forms (RT-1515 PR 2, PR 3): approve (the
 * reservation window), dispatch (an optional note; the whole approved quantity leaves), receive (a
 * quantity per line still in transit, its stock status and, with more than one active location at
 * the destination, the location), close, short-close (a required reason; what is still in transit
 * is written off, at once or after a second person approves, RTV-46) and cancel (a required reason). An action that moves, holds or writes off stock
 * asks first, naming the Transfer, its stores and the quantities (W3b-1).
 *
 * The page holds each action's write, so a retry after no answer, also after Back and the restored
 * draft, replays the same key and command (W3b-3). The key follows what the operator chose, never
 * the built command. When the Transfer moved on (another tab, a refusal "not in this state"), the
 * sheet shows the conflict and the current state instead of the form (W3b-2); every refusal re-reads
 * the Transfer, so the page below shows what the server holds.
 */

interface ActionValues {
  days: ExpiryDays;
  /** The cancel or short-close reason, or the dispatch note. */
  text: string;
  receive: ReceiveDraft;
}

export interface TransferNames {
  source: string;
  destination: string;
  product: (productId: string) => string;
}

function initialValues(transfer: ShipmentTransfer): ActionValues {
  return {
    days: DEFAULT_EXPIRY_DAYS,
    text: "",
    receive: {
      note: "",
      lines: inTransitLines(transfer).map((l) => ({
        lineId: l.id,
        quantity: "",
        disposition: "sellable",
        locationId: "",
      })),
    },
  };
}

/** Only the rows still in transit count: a line that left after a re-read drops out (classic). */
function liveReceive(v: ActionValues, transfer: ShipmentTransfer): ReceiveDraft {
  const shown = new Set(inTransitLines(transfer).map((l) => l.id));
  return { ...v.receive, lines: v.receive.lines.filter((l) => shown.has(l.lineId)) };
}

/**
 * What the operator chose for `action`: the Idempotency-Key follows this. A receive fingerprints
 * the operator's own draft, not the rows still shown: a re-read after an unanswered receipt can
 * drop a line the server already credited, and must not mint a new key for the rest.
 */
function actionInput(action: TransferAction, v: ActionValues) {
  if (action === "approve") return { days: v.days };
  if (action === "cancel") return { reason: v.text.trim() };
  if (action === "dispatch") return { note: v.text.trim() };
  if (action === "close") return { close: true };
  if (action === "shortClose") return { shortClose: v.text.trim() };
  return receiveOperatorInput(v.receive);
}

interface Checked {
  text?: MessageKey;
  receive?: ReturnType<typeof validateReceive>;
}

function check(action: TransferAction, v: ActionValues, transfer: ShipmentTransfer): Checked {
  if (action === "cancel") return { text: cancelReasonError(v.text) };
  if (action === "dispatch") return { text: noteError(v.text) };
  if (action === "shortClose") return { text: shortCloseReasonError(v.text) };
  if (action === "receive") {
    const found = validateReceive(liveReceive(v, transfer), transfer.lines);
    return hasReceiveErrors(found) ? { receive: found } : {};
  }
  return {};
}

const isClean = (c: Checked) => !c.text && !c.receive;

function isDirty(action: TransferAction, v: ActionValues): boolean {
  if (action === "approve") return v.days !== DEFAULT_EXPIRY_DAYS;
  if (action === "receive") {
    return v.receive.note.trim() !== "" || v.receive.lines.some((l) => l.quantity.trim() !== "");
  }
  return v.text.trim() !== "";
}

const WORDS: Readonly<
  Record<TransferAction, { title: MessageKey; submit: MessageKey; destructive?: true }>
> = {
  approve: { title: "transfers.approve.open", submit: "transfers.approve.submit" },
  dispatch: { title: "transfers.dispatch.open", submit: "transfers.dispatch.submit" },
  receive: { title: "transfers.receive.open", submit: "transfers.receive.submit" },
  close: { title: "transfers.close.open", submit: "transfers.close.submit" },
  shortClose: {
    title: "transfers.shortClose.open",
    submit: "transfers.shortClose.submit",
    destructive: true,
  },
  cancel: { title: "transfers.cancel.open", submit: "transfers.cancel.submit", destructive: true },
};

// --- Fields ---------------------------------------------------------------------------------

function TextField({
  action,
  value,
  error,
  disabled,
  onChange,
}: Readonly<{
  action: "cancel" | "dispatch" | "shortClose";
  value: string;
  error: MessageKey | undefined;
  disabled: boolean;
  onChange: (text: string) => void;
}>) {
  const t = useT();
  const c = useCountsCopy();
  const label: Record<typeof action, MessageKey> = {
    cancel: "transfers.cancel.reason",
    dispatch: "transfers.dispatch.note",
    shortClose: "transfers.shortClose.reason",
  };
  const required = action !== "dispatch";
  return (
    <Field
      label={t(label[action])}
      required={required}
      optionalLabel={required ? undefined : c.optional}
      error={error ? t(error) : undefined}
    >
      {(ids) => (
        <span className="d-input d-prod-textarea">
          <textarea
            id={ids.id}
            aria-describedby={ids.describedBy}
            aria-invalid={ids.invalid || undefined}
            aria-required={required || undefined}
            rows={3}
            maxLength={REASON_MAX_LENGTH}
            dir="auto"
            value={value}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
          />
        </span>
      )}
    </Field>
  );
}

function ApproveFields({
  days,
  disabled,
  onChange,
}: Readonly<{ days: ExpiryDays; disabled: boolean; onChange: (d: ExpiryDays) => void }>) {
  const t = useT();
  return (
    <>
      <p className="d-muted">{t("transfers.approve.intro")}</p>
      <RefSelect
        label={t("transfers.approve.window")}
        value={String(days)}
        options={EXPIRY_DAYS.map((d) => [String(d), t(`transfers.approve.days.${d}`)] as const)}
        disabled={disabled}
        onChange={(d) => onChange(Number(d) as ExpiryDays)}
      />
      <p>
        {t.rich("transfers.approve.until", { at: <DateTime value={expiryAt(days, new Date())} /> })}
      </p>
    </>
  );
}

function ReceiveRow({
  line,
  draft,
  name,
  error,
  locations,
  disabled,
  onChange,
}: Readonly<{
  line: ShipmentTransfer["lines"][number];
  draft: ReceiveLineDraft;
  name: string;
  error: MessageKey | undefined;
  locations: readonly StockLocation[] | null;
  disabled: boolean;
  onChange: (patch: Partial<ReceiveLineDraft>) => void;
}>) {
  const t = useT();
  return (
    <li className="d-transfer-line" data-testid="transfer-receive-line">
      <div className="d-transfer-linehead">
        <bdi dir="auto">{name}</bdi>
        <span className="d-muted">
          {t("transfers.lines.col.inTransit")}:{" "}
          <Mono value={`${fmtQty(line.inTransitQuantity)} ${line.stockingUnit}`} />
        </span>
      </div>
      <Field
        label={`${t("transfers.receive.quantity", { seq: line.lineSeq })} (${line.stockingUnit})`}
        error={error ? t(error) : undefined}
      >
        {(ids) => (
          <QuantityInput
            ids={ids}
            value={draft.quantity}
            disabled={disabled}
            onChange={(quantity) => onChange({ quantity })}
          />
        )}
      </Field>
      <RefSelect
        label={t("transfers.receive.disposition", { seq: line.lineSeq })}
        value={draft.disposition}
        options={DISPOSITIONS.map((d) => [d, t(inventoryStatusKey(d))] as const)}
        disabled={disabled}
        onChange={(d) => onChange({ disposition: d as Disposition })}
      />
      {locations ? (
        <RefSelect
          label={t("transfers.receive.location")}
          value={draft.locationId}
          options={[
            ["", t("inventory.move.location.primary")],
            ...locations
              .filter((l) => l.kind !== "primary")
              .map((l) => [l.id, `${l.name || l.code} (${t(locationKindKey(l.kind))})`] as const),
          ]}
          disabled={disabled}
          onChange={(locationId) => onChange({ locationId })}
        />
      ) : null}
    </li>
  );
}

function ReceiveFields({
  transfer,
  values,
  errors,
  names,
  locations,
  disabled,
  onChange,
}: Readonly<{
  transfer: ShipmentTransfer;
  values: ReceiveDraft;
  errors: ReturnType<typeof validateReceive> | undefined;
  names: TransferNames;
  locations: readonly StockLocation[] | null;
  disabled: boolean;
  onChange: (next: ReceiveDraft) => void;
}>) {
  const t = useT();
  const c = useCountsCopy();
  const change = (lineId: string, patch: Partial<ReceiveLineDraft>) =>
    onChange({
      ...values,
      lines: values.lines.map((l) => (l.lineId === lineId ? { ...l, ...patch } : l)),
    });
  return (
    <>
      <p className="d-muted">{t("transfers.receive.intro")}</p>
      <ul className="d-transfer-lines">
        {inTransitLines(transfer).map((line) => {
          const row = values.lines.find((l) => l.lineId === line.id);
          return row ? (
            <ReceiveRow
              key={line.id}
              line={line}
              draft={row}
              name={names.product(line.tenantProductRef)}
              error={errors?.perLine[line.id]}
              locations={locations}
              disabled={disabled}
              onChange={(patch) => change(line.id, patch)}
            />
          ) : null;
        })}
      </ul>
      <ErrorLine text={errors?.form ? t(errors.form) : undefined} />
      <Field
        label={t("transfers.receive.note")}
        optionalLabel={c.optional}
        error={errors?.note ? t(errors.note) : undefined}
      >
        {(ids) => (
          <span className="d-input d-prod-textarea">
            <textarea
              id={ids.id}
              aria-describedby={ids.describedBy}
              aria-invalid={ids.invalid || undefined}
              rows={2}
              dir="auto"
              value={values.note}
              disabled={disabled}
              onChange={(e) => onChange({ ...values, note: e.target.value })}
            />
          </span>
        )}
      </Field>
    </>
  );
}

/** What is still in transit on each line, listed before a short-close writes it off. */
function Remaining({
  transfer,
  names,
}: Readonly<{ transfer: ShipmentTransfer; names: TransferNames }>) {
  const t = useT();
  return (
    <>
      <p className="d-muted">{t("transfers.shortClose.intro")}</p>
      <p className="d-muted">{t("transfers.shortClose.mayWait")}</p>
      <ul className="d-transfer-remaining" aria-label={t("transfers.shortClose.listLabel")}>
        {inTransitLines(transfer).map((l) => (
          <li key={l.id} data-testid="transfer-short-close-line">
            {t.rich("transfers.confirm.line", {
              product: <bdi dir="auto">{names.product(l.tenantProductRef)}</bdi>,
              quantity: <Mono value={fmtQty(l.inTransitQuantity)} />,
              unit: <Mono value={l.stockingUnit} />,
            })}
          </li>
        ))}
      </ul>
    </>
  );
}

// --- The confirm ----------------------------------------------------------------------------

/** The quantities the confirm names: per line, what the action moves, holds or writes off. */
function confirmLines(
  action: TransferAction,
  transfer: ShipmentTransfer,
  receive: ReceiveDraft,
): { id: string; productId: string; quantity: string; unit: string; status?: Disposition }[] {
  if (action === "receive") {
    return receive.lines
      .filter((d) => d.quantity.trim() !== "")
      .flatMap((d) => {
        const line = transfer.lines.find((l) => l.id === d.lineId);
        return line
          ? [
              {
                id: d.lineId,
                productId: line.tenantProductRef,
                quantity: d.quantity.trim(),
                unit: line.stockingUnit,
                status: d.disposition,
              },
            ]
          : [];
      });
  }
  const lines = action === "shortClose" ? inTransitLines(transfer) : transfer.lines;
  return lines.map((l) => ({
    id: l.id,
    productId: l.tenantProductRef,
    quantity: action === "shortClose" ? l.inTransitQuantity : l.quantity,
    unit: l.stockingUnit,
  }));
}

const CONFIRM_LEAD: Partial<Record<TransferAction, MessageKey>> = {
  approve: "transfers.confirm.approve",
  dispatch: "transfers.confirm.dispatch",
  receive: "transfers.confirm.receive",
  shortClose: "transfers.confirm.shortClose",
};

function ConfirmBody({
  action,
  transfer,
  receive,
  names,
}: Readonly<{
  action: TransferAction;
  transfer: ShipmentTransfer;
  receive: ReceiveDraft;
  names: TransferNames;
}>) {
  const t = useT();
  const lead = CONFIRM_LEAD[action];
  return (
    <>
      <p>
        {t.rich("transfers.confirm.subject", {
          id: <Mono value={transfer.id.slice(-8)} />,
          source: <bdi dir="auto">{names.source}</bdi>,
          destination: <bdi dir="auto">{names.destination}</bdi>,
        })}
      </p>
      {lead ? <p>{t(lead)}</p> : null}
      <ul className="d-transfer-confirm" data-testid="transfer-confirm-lines">
        {confirmLines(action, transfer, receive).map((l) => (
          <li key={l.id}>
            {t.rich(l.status ? "transfers.confirm.receiveLine" : "transfers.confirm.line", {
              product: <bdi dir="auto">{names.product(l.productId)}</bdi>,
              quantity: <Mono value={fmtQty(l.quantity)} />,
              unit: <Mono value={l.unit} />,
              status: l.status ? t(inventoryStatusKey(l.status)) : "",
            })}
          </li>
        ))}
      </ul>
    </>
  );
}

// --- The sheet ------------------------------------------------------------------------------

function writeOf(
  action: TransferAction,
  writes: TransferActionWrites,
): TransferWrite<unknown, ShipmentTransfer | WriteOffRequest> {
  return writes[action] as TransferWrite<unknown, ShipmentTransfer | WriteOffRequest>;
}

function buildFor(
  action: TransferAction,
  v: ActionValues,
  transfer: ShipmentTransfer,
  multiLocation: boolean,
): () => unknown {
  if (action === "approve") return () => buildApproveCommand(v.days, new Date());
  if (action === "cancel") return () => buildCancelCommand(v.text);
  if (action === "dispatch") return () => buildDispatchCommand(v.text);
  if (action === "close") return buildCloseCommand;
  if (action === "shortClose") return () => buildShortCloseCommand(v.text);
  return () => buildReceiveCommand(liveReceive(v, transfer), multiLocation);
}

/** The destination's active locations, offered only when there is a choice (decision 967). */
function useReceiveLocations(transfer: ShipmentTransfer): StockLocation[] | null {
  const scope = useOverviewSession();
  const read = useStockLocations({ scope, storeId: transfer.destinationStoreId });
  const active = (read.data?.items ?? []).filter((l) => l.isActive);
  return active.length > 1 ? active : null;
}

function Conflict({ state }: Readonly<{ state: string }>) {
  const t = useT();
  return (
    <div className="d-count-err" role="alert" data-testid="transfer-conflict">
      <span>{t("transfers.conflict", { state: t(transferStateKey(state)) })}</span>
    </div>
  );
}

type SheetProps = Readonly<{
  action: TransferAction;
  transfer: ShipmentTransfer;
  /** The page's writes: their held keys outlive the sheet (Back, then a restored draft). */
  writes: TransferActionWrites;
  names: TransferNames;
  draft: DraftRef;
  panel: string;
  onClose: () => void;
  /** The actions the Transfer offers this caller now. */
  offered: readonly TransferAction[];
  /** `waiting`: a short-close that needs a second person first. */
  onDone: (waiting?: WriteOffRequest) => void;
}>;

const FOCUS: Readonly<Record<TransferAction, string>> = {
  approve: "select",
  dispatch: "textarea",
  receive: "input",
  close: "button",
  shortClose: "textarea",
  cancel: "textarea",
};

function ActionFields({
  action,
  transfer,
  values,
  checked,
  names,
  locations,
  disabled,
  edit,
}: Readonly<{
  action: TransferAction;
  transfer: ShipmentTransfer;
  values: ActionValues;
  checked: Checked;
  names: TransferNames;
  locations: StockLocation[] | null;
  disabled: boolean;
  edit: (patch: Partial<ActionValues>) => void;
}>) {
  const t = useT();
  const busy = disabled;
  return (
    <>
      {action === "approve" ? (
        <>
          <ApproveFields days={values.days} disabled={busy} onChange={(days) => edit({ days })} />
          <ApproveStock transfer={transfer} names={names} />
        </>
      ) : null}
      {action === "receive" ? (
        <ReceiveFields
          transfer={transfer}
          values={values.receive}
          errors={checked.receive}
          names={names}
          locations={locations}
          disabled={busy}
          onChange={(receive) => edit({ receive })}
        />
      ) : null}
      {action === "shortClose" ? <Remaining transfer={transfer} names={names} /> : null}
      {action === "close" ? <p>{t("transfers.close.confirm")}</p> : null}
      {action === "dispatch" ? <p>{t("transfers.dispatch.confirm")}</p> : null}
      {action === "cancel" ? <p className="d-muted">{t("transfers.cancel.intro")}</p> : null}
      {action === "cancel" || action === "dispatch" || action === "shortClose" ? (
        <TextField
          action={action}
          value={values.text}
          error={checked.text}
          disabled={busy}
          onChange={(text) => edit({ text })}
        />
      ) : null}
    </>
  );
}

/** Receive reads the destination's locations first; the other actions read nothing more. */
function ReceiveSheet(props: SheetProps): React.JSX.Element {
  const locations = useReceiveLocations(props.transfer);
  return <ActionSheet {...props} locations={locations} />;
}

export function TransferActionSheet(props: SheetProps): React.JSX.Element {
  return props.action === "receive" ? (
    <ReceiveSheet {...props} />
  ) : (
    <ActionSheet {...props} locations={null} />
  );
}

function ActionSheet({
  action,
  transfer,
  writes,
  names,
  draft,
  panel,
  onClose,
  offered,
  onDone,
  locations,
}: SheetProps & Readonly<{ locations: StockLocation[] | null }>): React.JSX.Element {
  const t = useT();
  const c = useCountsCopy();
  const formId = useId();
  const qc = useQueryClient();
  const write = writeOf(action, writes);
  const form = useDraftForm<ActionValues>(draft, panel);
  const openedWith = useOpenedWith(write, Boolean(form.restored));
  const [values, setValues] = useState<ActionValues>(
    () => form.restored ?? initialValues(transfer),
  );
  const [checked, setChecked] = useState<Checked>({});
  const [asking, setAsking] = useState(false);
  const [recorded, setRecorded] = useState(false);
  const dirty = isDirty(action, values);
  form.sync(values, dirty);
  const input = actionInput(action, values);
  // The Transfer moved on (another tab, or a refusal re-read it): this action no longer applies.
  const stale = !recorded && !offered.includes(action);
  const busy = write.pending;
  const retry = isUnresolved(write.outcome) && write.holds(input);
  // The shared Retry-After window after a 429: nothing is sent until it ends (classic GatedButton).
  const waiting = useRateLimit().active;

  const edit = (patch: Partial<ActionValues>) => {
    write.clearRefusal();
    const next = { ...values, ...patch };
    setValues(next);
    if (!isClean(checked)) setChecked(check(action, next, transfer));
  };

  // One send at a time: a second click lands before the pending state re-renders.
  const sending = useRef(false);

  async function send(): Promise<void> {
    // A confirm left open while the Transfer moved on never sends: the conflict shows instead.
    if (sending.current || write.pending || stale || waiting) {
      if (stale) setAsking(false);
      return;
    }
    sending.current = true;
    try {
      await sendNow();
    } finally {
      sending.current = false;
    }
  }

  async function sendNow(): Promise<void> {
    await form.track(
      async () => {
        const { outcome, saved } = await write.submit(
          input,
          buildFor(action, values, transfer, Boolean(locations)),
        );
        setAsking(false);
        if (outcome.kind !== "recorded") {
          // A refusal, or an unknown result, may mean the Transfer moved on: read it again, so the
          // conflict shows.
          void qc.invalidateQueries({ queryKey: ["transfers"] });
        }
        if (outcome.kind !== "recorded") return false;
        setRecorded(true);
        form.settle();
        onDone(saved?.state === "pending" ? saved : undefined);
        return true;
      },
      () => setAsking(false),
    );
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>): void {
    e.preventDefault();
    if (write.pending || stale || waiting) return;
    // An unanswered attempt whose input is unchanged resends its held command as it was: checking
    // it against balances that it may already have moved would block the replay.
    if (retry) {
      void send();
      return;
    }
    const found = check(action, values, transfer);
    setChecked(found);
    if (!isClean(found)) return;
    if (asksFirst(action)) setAsking(true);
    else void send();
  }

  const words = WORDS[action];
  return (
    <>
      <FormSheet
        c={c}
        form={form}
        dirty={dirty}
        busy={busy}
        onClose={onClose}
        title={t(words.title)}
        productName={`${names.source} → ${names.destination}`}
        initialFocus={FOCUS[action]}
        formId={formId}
        submitLabel={retry && !stale ? t("transfers.write.retry") : t(words.submit)}
        submitDisabled={stale || waiting}
        submitVariant={words.destructive ? "danger" : "primary"}
      >
        {stale ? <Conflict state={transfer.state} /> : null}
        <form id={formId} onSubmit={onSubmit} noValidate className="d-prod-editfields">
          <ActionFields
            action={action}
            transfer={transfer}
            values={values}
            checked={checked}
            names={names}
            locations={locations}
            disabled={busy}
            edit={edit}
          />
          <TransferOutcome write={write} input={input} openedWith={openedWith} movedOn={stale} />
        </form>
      </FormSheet>
      {asking && !stale ? (
        <ConfirmDialog
          title={t(words.title)}
          body={
            <ConfirmBody
              action={action}
              transfer={transfer}
              receive={liveReceive(values, transfer)}
              names={names}
            />
          }
          confirmLabel={t(words.submit)}
          cancelLabel={t("transfers.confirm.keep")}
          destructive={words.destructive}
          busy={busy}
          confirmDisabled={waiting}
          onConfirm={() => void send()}
          onCancel={() => {
            if (!busy) setAsking(false);
          }}
        />
      ) : null}
    </>
  );
}
