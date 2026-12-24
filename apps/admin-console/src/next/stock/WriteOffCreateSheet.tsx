import { useOverviewSession } from "@/attention/useOverviewPanels";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import type { CatalogProduct } from "@/lib/catalog-queries";
import { useRateLimit } from "@/lib/useRateLimit";
import { useLineStocks } from "@/stock-core/useLineStocks";
import { type CreateBody, type KeyedWrite, WRITE_OFFS_KEY } from "@/stock-core/useWriteOffs";
import {
  type DraftErrors,
  MAX_LINES,
  NEW_PANEL,
  REASON_MAX,
  type WriteOffDraft,
  type WriteOffLineDraft,
  buildCreate,
  hasErrors,
  isOwnerOrAdmin,
  localInput,
  validateDraft,
} from "@/stock-core/writeOffLogic";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link } from "react-router";
import { useShell } from "../frame/context";
import { AddResults, SearchRow } from "../panel/ProductFind";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet, RefSelect, useFocusFirstInvalid } from "../panel/formParts";
import { Button, Field, TextInput } from "../ui";
import { WriteOffLine, lineErrorText } from "./WriteOffLine";
import type { StockCopy } from "./copy";
import { ErrorLine } from "./transferParts";
import { AnswerLine } from "./writeOffParts";
import type { WriteOffsCopy } from "./writeOffsCopy";

/**
 * RTV-30 "Record a write-off" (`?panel=writeoff-new`): a store, one reason and time of loss for all
 * lines (a line may have its own), and 1 to 100 products found with the shared picker. The server
 * decides whether stock changes at once or waits. A request that got no answer is shown frozen and
 * resent as it was; the page holds it, so closing the sheet keeps it.
 */
type Write = KeyedWrite<CreateBody<WriteOffDraft>>;

interface SheetProps {
  s: StockCopy;
  c: WriteOffsCopy;
  write: Write;
  draft: DraftRef;
  /** A blank form, or a copy of an old request's lines. */
  start: WriteOffDraft;
  onClose: () => void;
  onCreated: (storeId: string, requestId: string) => void;
}

/** The held request, as it was sent: send it again, or go and look at the list. */
export function WriteOffFrozenSheet({
  c,
  write,
  draft,
  onClose,
  onCreated,
  held,
}: Readonly<Omit<SheetProps, "s" | "start"> & { held: CreateBody<WriteOffDraft> }>) {
  const formId = useId();
  const qc = useQueryClient();
  const form = useDraftForm<WriteOffDraft>(draft, NEW_PANEL);
  const waiting = useRateLimit().active;
  const { adapter } = useShell();
  const store = adapter.useStores().rows.find((r) => r.id === held.storeId);
  // A refusal of the resend drops the held body: the form opens again with what was sent.
  form.sync(held.draft, false);
  async function again(): Promise<void> {
    await form.track(
      async () => {
        const answer = await write.submit(() => held);
        if (answer?.kind !== "done") return false;
        form.settle();
        onCreated(answer.request.storeId, answer.request.id);
        return true;
      },
      () => undefined,
    );
  }
  return (
    <FormSheet
      c={{ ...c, cancel: c.checkList }}
      form={form}
      dirty={false}
      busy={write.pending}
      onClose={() => {
        void qc.invalidateQueries({ queryKey: [WRITE_OFFS_KEY] });
        onClose();
      }}
      title={c.formTitle}
      initialFocus="button[type=submit]"
      formId={formId}
      submitLabel={c.sendAgain}
      submitDisabled={waiting}
    >
      <p className="d-wo-flag">{c.frozen}</p>
      <p>
        <bdi>{store?.name ?? c.nameUnknown}</bdi>
      </p>
      <ul className="d-wo-products">
        {held.draft.lines.map((l) => (
          <li key={l.id}>
            <bdi dir="auto">{l.name}</bdi>
            <bdi dir="ltr" className="d-mono">
              {l.quantity}
            </bdi>
            <bdi dir="auto">{l.reason ?? held.draft.reason}</bdi>
          </li>
        ))}
      </ul>
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          if (!write.pending && !waiting) void again();
        }}
      >
        <AnswerLine c={c} answer={write.answer} unknown />
      </form>
    </FormSheet>
  );
}

/** The stores to record at: the active store only, when one is set. */
function useStoreChoices(c: WriteOffsCopy) {
  const { adapter } = useShell();
  const stores = adapter.useStores();
  const active = adapter.scope.storeId;
  const rows = active
    ? [{ id: active, name: adapter.scope.storeName ?? undefined }]
    : [...stores.rows];
  return {
    active,
    failed: !active && stores.state === "error",
    retry: stores.retry,
    rows: rows.map((r) => [r.id, r.name ?? c.nameUnknown] as const),
  };
}

function StoresFailed({ c, retry }: Readonly<{ c: WriteOffsCopy; retry: () => void }>) {
  return (
    <>
      <ErrorLine text={c.loadFailed} />
      <Button size="sm" onClick={retry}>
        {c.retry}
      </Button>
    </>
  );
}

function AddProduct({
  c,
  tenantId,
  full,
  disabled,
  onAdd,
}: Readonly<{
  c: WriteOffsCopy;
  tenantId: string;
  full: boolean;
  disabled: boolean;
  onAdd: (p: CatalogProduct, mode: "none" | "batch") => void;
}>) {
  const [q, setQ] = useState("");
  const [refusal, setRefusal] = useState<string>();
  function choose(p: CatalogProduct): void {
    const mode = p.trackingMode;
    if (mode === "none" || mode === "batch") {
      setRefusal(full ? c.errors.tooMany : undefined);
      if (!full) onAdd(p, mode);
    } else {
      setRefusal(mode === "serial" ? c.serialRefused : c.trackingUnknown);
    }
  }
  return (
    <div className="d-count-search">
      <SearchRow label={c.addProduct} disabled={disabled} clearAfter onSearch={setQ} />
      {q ? (
        <AddResults
          q={q}
          tenantId={tenantId}
          disabled={disabled}
          listLabel={c.addProduct}
          addLabel={c.addLine}
          onAdd={choose}
        />
      ) : null}
      <ErrorLine text={refusal} />
    </div>
  );
}

/** The server's refusal of one line, with the way to record a shortage by counting. */
function lineRefusal(
  c: WriteOffsCopy,
  write: Write,
  index: number,
  storeId: string,
): React.ReactNode {
  const a = write.answer;
  if (a?.kind !== "refused" || a.lineNo !== index + 1) return null;
  return (
    <>
      <AnswerLine c={c} answer={a} />
      {a.code === "counted_shortage_needs_count_session" ? (
        <Link to={`/next/stock/counts/${storeId}`}>{c.countLink}</Link>
      ) : null}
    </>
  );
}

function newLine(id: number, p: CatalogProduct, mode: "none" | "batch"): WriteOffLineDraft {
  return {
    id,
    productId: p.productId,
    name: p.name,
    trackingMode: mode,
    identityId: null,
    quantity: "",
    status: "sellable",
    locationId: "",
    kind: "event",
    reason: null,
    at: null,
  };
}

/** The active store, else the chosen one, else the only one. */
function storeOf(stores: ReturnType<typeof useStoreChoices>, chosen: string): string {
  if (stores.active) return stores.active;
  if (chosen) return chosen;
  return stores.rows.length === 1 ? (stores.rows[0]?.[0] ?? "") : "";
}

/** Each product's on-hand at the store, and the unit a line is sent in. */
function useUnits(
  scope: ReturnType<typeof useOverviewSession>,
  storeId: string,
  lines: readonly WriteOffLineDraft[],
) {
  const ids = lines.map((l) => l.productId);
  const stocks = useLineStocks(scope, storeId, ids);
  const units = new Map(
    ids.map((id) => [id, stocks.get(id)?.onHand?.stockingUnit?.trim() || undefined]),
  );
  return { stocks, units };
}

/** One reason and time of loss for every line, and the request's note. */
function CommonFields({
  c,
  values,
  errors,
  disabled: busy,
  edit,
}: Readonly<{
  c: WriteOffsCopy;
  values: WriteOffDraft;
  errors: DraftErrors;
  disabled: boolean;
  edit: (patch: (v: WriteOffDraft) => WriteOffDraft) => void;
}>) {
  // The shared reason and time answer for every line that has none of its own.
  const shared = values.lines.filter((l) => errors.perLine[l.id]);
  const reasonError = shared.find((l) => l.reason === null && errors.perLine[l.id]?.reason);
  const timeError = shared.find((l) => l.at === null && errors.perLine[l.id]?.at);
  const said = lineErrorText(
    c,
    reasonError || timeError
      ? {
          reason: reasonError ? errors.perLine[reasonError.id]?.reason : undefined,
          at: timeError ? errors.perLine[timeError.id]?.at : undefined,
        }
      : undefined,
  );
  return (
    <>
      <Field label={c.commonReason} error={said.reason}>
        {(f) => (
          <TextInput
            id={f.id}
            aria-describedby={f.describedBy}
            invalid={f.invalid}
            dir="auto"
            maxLength={REASON_MAX}
            value={values.reason}
            disabled={busy}
            onChange={(e) => {
              const reason = e.target.value;
              edit((v) => ({ ...v, reason }));
            }}
          />
        )}
      </Field>
      <Field label={c.commonTime} hint={c.timeHint} error={said.at}>
        {(f) => (
          <TextInput
            id={f.id}
            aria-describedby={f.describedBy}
            invalid={f.invalid}
            type="datetime-local"
            dir="ltr"
            value={values.at}
            disabled={busy}
            onChange={(e) => {
              const at = e.target.value;
              edit((v) => ({ ...v, at }));
            }}
          />
        )}
      </Field>
      <Button
        size="sm"
        disabled={busy}
        onClick={() => edit((v) => ({ ...v, at: localInput(new Date()) }))}
      >
        {c.now}
      </Button>
      <Field
        label={c.note}
        optionalLabel={c.optional}
        error={errors.note ? c.errors.tooLong(REASON_MAX) : undefined}
      >
        {(f) => (
          <TextInput
            id={f.id}
            aria-describedby={f.describedBy}
            invalid={f.invalid}
            dir="auto"
            value={values.note}
            disabled={busy}
            onChange={(e) => {
              const note = e.target.value;
              edit((v) => ({ ...v, note }));
            }}
          />
        )}
      </Field>
    </>
  );
}

export function WriteOffCreateSheet({
  c,
  write,
  draft,
  start,
  onClose,
  onCreated,
}: Readonly<SheetProps>) {
  const formId = useId();
  const scope = useOverviewSession();
  const role = useActiveContextValue().context?.active_role_code ?? null;
  const stores = useStoreChoices(c);
  const form = useDraftForm<WriteOffDraft>(draft, NEW_PANEL);
  const [values, setValues] = useState<WriteOffDraft>(() => form.restored ?? start);
  const [submitted, setSubmitted] = useState(false);
  const waiting = useRateLimit().active;
  const storeId = storeOf(stores, values.storeId);
  const { stocks, units } = useUnits(scope, storeId, values.lines);
  const dirty = JSON.stringify(values) !== JSON.stringify(start);
  form.sync(values, dirty);
  const busy = write.pending;
  const errors: DraftErrors = submitted ? validateDraft(values, storeId, units) : { perLine: {} };
  const focusInvalid = useFocusFirstInvalid(formId);

  // An edit makes a refusal stale.
  const edit = (patch: (v: WriteOffDraft) => WriteOffDraft) => {
    write.clear();
    setValues(patch);
  };
  const editLine = (id: number, patch: Partial<WriteOffLineDraft>) =>
    edit((v) => ({ ...v, lines: v.lines.map((l) => (l.id === id ? { ...l, ...patch } : l)) }));

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (busy || waiting) return;
    setSubmitted(true);
    if (hasErrors(validateDraft(values, storeId, units))) {
      focusInvalid();
      return;
    }
    const sent = { ...values, storeId };
    await form.track(
      async () => {
        const answer = await write.submit(() => ({
          storeId,
          command: buildCreate(sent, units),
          draft: sent,
        }));
        if (answer?.kind !== "done") return false;
        form.settle();
        onCreated(answer.request.storeId, answer.request.id);
        return true;
      },
      () => undefined,
    );
  }

  // A refusal naming a line that is on screen is said there; any other is said below.
  const refusedLine = write.answer?.kind === "refused" ? write.answer.lineNo : undefined;
  const onLine = refusedLine !== undefined && refusedLine <= values.lines.length;
  return (
    <FormSheet
      c={c}
      form={form}
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      title={c.formTitle}
      initialFocus="select, input"
      formId={formId}
      submitLabel={c.submit}
      submitDisabled={waiting}
    >
      {stores.failed ? <StoresFailed c={c} retry={stores.retry} /> : null}
      <RefSelect
        label={c.store}
        required
        hint={values.lines.length > 0 ? c.storeChanged : undefined}
        value={storeId}
        options={[["", c.chooseStore], ...stores.rows]}
        error={errors.store ? c.errors.store : undefined}
        disabled={busy}
        onChange={(id) =>
          edit((v) => ({
            ...v,
            storeId: id,
            lines: v.lines.map((l) => ({ ...l, locationId: "", identityId: null })),
          }))
        }
      />
      <form id={formId} onSubmit={(e) => void onSubmit(e)} noValidate className="d-prod-editfields">
        <CommonFields c={c} values={values} errors={errors} disabled={busy} edit={edit} />
      </form>
      {values.lines.length === 0 ? <p className="d-muted">{c.noLines}</p> : null}
      <ul className="d-wo-lines">
        {values.lines.map((line, index) => (
          <WriteOffLine
            key={line.id}
            c={c}
            scope={scope}
            storeId={storeId}
            line={line}
            stock={stocks.get(line.productId)}
            errors={errors.perLine[line.id]}
            serverError={lineRefusal(c, write, index, storeId)}
            listsBatches={isOwnerOrAdmin(role) || role === null}
            common={{ reason: values.reason, at: values.at }}
            disabled={busy}
            onChange={(patch) => editLine(line.id, patch)}
            onRemove={() => edit((v) => ({ ...v, lines: v.lines.filter((l) => l.id !== line.id) }))}
          />
        ))}
      </ul>
      <ErrorLine
        text={
          errors.lines ? (errors.lines === "none" ? c.errors.lines : c.errors.tooMany) : undefined
        }
      />
      {scope.tenantId ? (
        <AddProduct
          c={c}
          tenantId={scope.tenantId}
          full={values.lines.length >= MAX_LINES}
          disabled={busy}
          onAdd={(p, mode) =>
            edit((v) => ({
              ...v,
              lines: [...v.lines, newLine(v.nextId, p, mode)],
              nextId: v.nextId + 1,
            }))
          }
        />
      ) : null}
      {onLine ? null : <AnswerLine c={c} answer={write.answer} />}
    </FormSheet>
  );
}
