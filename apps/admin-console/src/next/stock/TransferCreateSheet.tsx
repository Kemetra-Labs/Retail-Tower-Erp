import { useOverviewSession } from "@/attention/useOverviewPanels";
import { type MessageKey, useT } from "@/i18n";
import type { CatalogProduct } from "@/lib/catalog-queries";
import type { CreateShipmentTransferCommand, TrackingIdentity } from "@/lib/inventory-queries";
import { trimQuantity } from "@/lib/quantity";
import { useRateLimit } from "@/lib/useRateLimit";
import { isUnresolved } from "@/lib/write-attempts";
import type { InventoryScope } from "@/stock-core/inventoryRead";
import {
  type AddRefusal,
  type CreateErrors,
  type LineDraft,
  type LineErrors,
  REASON_MAX_LENGTH,
  addRefusal,
  buildCreateCommand,
  hasCreateErrors,
  validateCreate,
} from "@/stock-core/transferWriteLogic";
import { type LineStock, useLineStocks } from "@/stock-core/useLineStocks";
import type { TransferWrite } from "@/stock-core/useTransferWrites";
import { useTransferDestinations, useTransferIdentities } from "@/stock-core/useTransfers";
import { useId, useState } from "react";
import { useShell } from "../frame/context";
import { Ic } from "../icons";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet, RefSelect } from "../panel/formParts";
import { fmtQty } from "../quantity";
import { Button, Field, Note } from "../ui";
import { AddResults, SearchRow } from "./ProductFind";
import type { StockCopy } from "./copy";
import { Mono } from "./countParts";
import { useCountsCopy } from "./countsCopy";
import { Qty } from "./quantity";
import { ErrorLine, QuantityInput, TransferOutcome, useOpenedWith } from "./transferParts";
import type { TransferProposal } from "./transferProposal";

/**
 * RT-1755 (W3a) "New transfer" (`?panel=transfer-new` on Stock > Transfers), as the classic drawer
 * (RT-1515 PR 2): a source store from the caller's stores, a destination from every other ACTIVE
 * store of the tenant (a store-limited caller may send anywhere: the tenant's store list, not the
 * caller's), 1 to 100 lines found with the shared product picker (a batch product names its batch),
 * each showing the source store's Physical and Sellable on-hand and its stocking unit, and an
 * optional reason. It records a Draft: nothing moves until it is approved. The Idempotency-Key
 * follows what the operator chose (never the live stocking-unit read), and the page holds it, so a
 * retry after no answer, also after Back, replays the same request. A refusal reads by its code.
 *
 * RTV-65: opened from a Reorder suggestion, it starts with that store as the destination and one
 * line with the served quantity. The person chooses the source store and may change everything; a
 * source store that counts the product in another unit needs a quantity typed in its own unit, and so
 * does any quantity typed for one store and then sent from another that counts differently.
 */

interface Draft {
  source: string;
  destination: string;
  reason: string;
  lines: LineDraft[];
  nextId: number;
  /** RTV-65: the Reorder suggestion this form was opened from; kept with the form, also after Back. */
  from: TransferProposal | null;
}

const EMPTY: Draft = { source: "", destination: "", reason: "", lines: [], nextId: 1, from: null };
const NO_ERRORS: CreateErrors = { perLine: {} };

function AddProduct({
  tenantId,
  lines,
  disabled,
  onAdd,
}: Readonly<{
  tenantId: string;
  lines: readonly LineDraft[];
  disabled: boolean;
  onAdd: (p: CatalogProduct) => void;
}>) {
  const t = useT();
  const [q, setQ] = useState("");
  const [refusal, setRefusal] = useState<AddRefusal | undefined>();
  const choose = (p: CatalogProduct) => {
    const found = addRefusal(p, lines);
    setRefusal(found);
    if (!found) onAdd(p);
  };
  return (
    <div className="d-count-search">
      <p className="d-muted">{t("transfers.create.addProductHelp")}</p>
      <SearchRow label={t("transfers.create.addProduct")} disabled={disabled} onSearch={setQ} />
      {q ? (
        <AddResults
          q={q}
          tenantId={tenantId}
          disabled={disabled}
          listLabel={t("transfers.create.addProduct")}
          addLabel={(name) => t("transfers.create.addLine", { name })}
          onAdd={choose}
        />
      ) : null}
      <ErrorLine text={refusal ? t(refusal) : undefined} />
    </div>
  );
}

/** The source store's figures for the line, or why its unit is unknown. */
function StockFigures({
  s,
  stock,
  hasSource,
}: Readonly<{ s: StockCopy; stock: LineStock | undefined; hasSource: boolean }>) {
  const t = useT();
  if (!hasSource) return <p className="d-muted">{t("transfers.create.stock.noSource")}</p>;
  if (!stock || stock.state === "loading") {
    return <p className="d-muted">{t("transfers.create.stock.loading")}</p>;
  }
  if (stock.state === "failed" || !stock.onHand) {
    return (
      <div className="d-today-readerr" role="alert">
        <Ic name="alert" size="sm" />
        <span>{t("transfers.create.stock.failed")}</span>
        <button type="button" className="d-btn d-btn--sm" onClick={stock.retry}>
          {s.retry}
        </button>
      </div>
    );
  }
  const { quantity, sellableQuantity, stockingUnit } = stock.onHand;
  return (
    <dl className="d-stock-meta d-transfer-figures">
      <div>
        <dt>{t("transfers.create.stock.physical")}</dt>
        <dd>
          <Mono value={fmtQty(quantity)} />
        </dd>
      </div>
      <div>
        <dt>{t("transfers.create.stock.sellable")}</dt>
        <dd>
          <Mono value={fmtQty(sellableQuantity)} />
        </dd>
      </div>
      <div>
        <dt>{t("transfers.lines.col.unit")}</dt>
        <dd>
          {stockingUnit?.trim() ? (
            <Mono value={stockingUnit} />
          ) : (
            t("transfers.create.stock.noUnit")
          )}
        </dd>
      </div>
    </dl>
  );
}

/** What the batch list says instead of (or before) its choices, if anything. */
function identityNote(list: {
  isLoading: boolean;
  error?: { kind: string };
  rows: readonly TrackingIdentity[];
  hasMore: boolean;
}): MessageKey | null {
  if (list.isLoading) return "common.loading";
  if (list.error) {
    return list.error.kind === "not-found"
      ? "transfers.create.identitiesUnavailable"
      : "transfers.create.identitiesFailed";
  }
  return list.rows.some((i) => i.kind === "batch") || list.hasMore
    ? null
    : "transfers.create.identitiesEmpty";
}

/** A batch product's batch: the product's batches, chosen by code (classic IdentityChoice). */
export function BatchChoice({
  scope,
  line,
  error,
  disabled,
  onChoose,
  kept,
}: Readonly<{
  scope: InventoryScope;
  line: LineDraft;
  error: MessageKey | undefined;
  disabled: boolean;
  onChoose: (identityId: string, code: string) => void;
  /**
   * RTV-143: what names a chosen batch that is not among the listed ones, so that it is never sent
   * unseen. `complete`: the whole list was read, so it is not merely on a later page.
   */
  kept?: (complete: boolean) => React.ReactNode;
}>) {
  const t = useT();
  const list = useTransferIdentities(scope, line.productId);
  const batches = list.rows.filter((i) => i.kind === "batch");
  const unlisted =
    kept !== undefined && line.identityId && !batches.some((i) => i.id === line.identityId);
  const note = identityNote(list);
  return (
    <fieldset className="d-count-results" disabled={disabled}>
      <legend>{t("transfers.create.identity")}</legend>
      {/* "No batch is recorded" would contradict the kept one. */}
      {note && !(unlisted && note === "transfers.create.identitiesEmpty") ? (
        <p className="d-muted">{t(note)}</p>
      ) : null}
      {batches.map((i) => (
        <label key={i.id} className="d-check">
          <input
            type="radio"
            name={`d-transfer-batch-${line.id}`}
            checked={line.identityId === i.id}
            onChange={() => onChoose(i.id, i.code)}
          />
          <span>
            <Mono value={i.code} />
          </span>
        </label>
      ))}
      {unlisted ? (
        <label className="d-check">
          <input type="radio" name={`d-transfer-batch-${line.id}`} checked readOnly />
          <span>{kept(!list.isLoading && !list.error && !list.inlineError && !list.hasMore)}</span>
        </label>
      ) : null}
      {list.inlineError ? <ErrorLine text={t("transfers.create.identitiesFailed")} /> : null}
      {(list.error && list.error.kind !== "not-found") || list.inlineError ? (
        <Button size="sm" onClick={list.retry}>
          {t("catalog.picker.retry")}
        </Button>
      ) : null}
      {list.hasMore ? (
        <Button size="sm" onClick={list.loadMore} disabled={list.isFetchingNextPage}>
          {t("transfers.create.identitiesMore")}
        </Button>
      ) : null}
      <ErrorLine text={error ? t(error) : undefined} />
    </fieldset>
  );
}

/** What every line card needs from the sheet. */
interface LineCtx {
  s: StockCopy;
  scope: InventoryScope;
  hasSource: boolean;
  disabled: boolean;
}

function LineCard({
  ctx,
  line,
  stock,
  errors,
  onChange,
  onRemove,
}: Readonly<{
  ctx: LineCtx;
  line: LineDraft;
  stock: LineStock | undefined;
  errors: LineErrors | undefined;
  onChange: (patch: Partial<LineDraft>) => void;
  onRemove: () => void;
}>) {
  const { s, scope, hasSource, disabled } = ctx;
  const t = useT();
  const unit = stock?.onHand?.stockingUnit?.trim();
  return (
    <li className="d-transfer-line" data-testid="transfer-create-line">
      <div className="d-transfer-linehead">
        <bdi dir="auto">{line.name}</bdi>
        <Button size="sm" variant="text" disabled={disabled} onClick={onRemove}>
          {t("transfers.create.removeLine", { name: line.name })}
        </Button>
      </div>
      <StockFigures s={s} stock={stock} hasSource={hasSource} />
      <ErrorLine text={errors?.unit ? t(errors.unit) : undefined} />
      {line.trackingMode === "batch" ? (
        <BatchChoice
          scope={scope}
          line={line}
          error={errors?.identity}
          disabled={disabled}
          onChoose={(identityId) => onChange({ identityId })}
        />
      ) : null}
      <Field
        label={
          unit ? `${t("transfers.create.quantity")} (${unit})` : t("transfers.create.quantity")
        }
        error={errors?.quantity ? t(errors.quantity) : undefined}
        required
      >
        {(ids) => (
          <QuantityInput
            ids={ids}
            value={line.quantity}
            disabled={disabled}
            // The unit on screen as it is typed; none yet (no source store) keeps the suggestion's.
            onChange={(quantity) => onChange({ quantity, quantityUnit: unit || line.quantityUnit })}
          />
        )}
      </Field>
      <ErrorLine text={errors?.duplicate ? t(errors.duplicate) : undefined} />
    </li>
  );
}

/**
 * A chosen destination that is no longer offered (it was made inactive meanwhile) is refused as
 * unchosen, once the choices have loaded: the API would still accept an inactive store.
 */
function withGoneDestination(
  found: CreateErrors,
  destination: string,
  destinations: { options: readonly { id: string }[]; loaded: boolean },
): CreateErrors {
  if (found.destination || !destination || !destinations.loaded) return found;
  return destinations.options.some((d) => d.id === destination)
    ? found
    : { ...found, destination: "transfers.create.error.destination" };
}

/** Never built: on "the same request again" the held command is resent as first built. */
function emptyBuilt(): Parameters<typeof buildCreateCommand>[0] {
  return { sourceStoreId: "", destinationStoreId: "", reason: "", lines: [] };
}

/** What the operator chose: the key follows this, never the built command (classic). */
function operatorInput(v: Draft) {
  return {
    sourceStoreId: v.source,
    destinationStoreId: v.destination,
    reason: v.reason.trim(),
    lines: v.lines.map((l) => ({
      productId: l.productId,
      identityId: l.identityId,
      quantity: l.quantity.trim(),
    })),
  };
}

/**
 * The source choices: with an active store the API reads and writes only that store, so it is the
 * one choice (classic `usePickerStores`); otherwise the caller's stores.
 */
function sourceChoices(
  activeStoreId: string | null,
  activeName: string | null,
  rows: readonly { id: string; name?: string | null }[],
): { id: string; name?: string | null }[] {
  if (!activeStoreId) return [...rows];
  const listed = rows.find((r) => r.id === activeStoreId);
  return [{ id: activeStoreId, name: listed?.name ?? activeName }];
}

/** The source stores the sheet offers; a pinned active store never reads as failed. */
function useSourceStores(activeStoreId: string | null) {
  const { adapter } = useShell();
  const stores = adapter.useStores();
  const rows = sourceChoices(activeStoreId, adapter.scope.storeName, stores.rows);
  return { ...stores, state: activeStoreId ? "ready" : stores.state, rows };
}

function newLine(id: number, p: CatalogProduct): LineDraft {
  return {
    id,
    productId: p.productId,
    name: p.name,
    trackingMode: p.trackingMode as LineDraft["trackingMode"],
    identityId: null,
    quantity: "",
    unit: undefined,
  };
}

/** What the sheet starts from: nothing, or a Reorder suggestion's store, product and quantity. */
function startOf(proposal: TransferProposal | null): Draft {
  if (!proposal) return EMPTY;
  const { storeId, productId, productName, quantity, unit } = proposal;
  const line: LineDraft = {
    id: 1,
    productId,
    name: productName,
    // Only an untracked product's figure is trusted, so only those are proposed (`proposalOf`).
    trackingMode: "none",
    identityId: null,
    quantity: trimQuantity(quantity),
    unit: undefined,
    quantityUnit: unit,
  };
  return { ...EMPTY, destination: storeId, lines: [line], nextId: 2, from: proposal };
}

/**
 * Changed since it opened: an untouched suggestion closes without a question. A request with no
 * answer always asks: its held key is what stops a second draft.
 */
function isDirty(v: Draft, start: Draft, retry: boolean): boolean {
  return retry || JSON.stringify(operatorInput(v)) !== JSON.stringify(operatorInput(start));
}

function ProposalNote({
  proposal,
}: Readonly<{ proposal: TransferProposal | null }>): React.JSX.Element | null {
  const t = useT();
  if (!proposal) return null;
  return (
    <Note kind="info" title={t("transfers.create.proposal.title")}>
      <p>
        {t.rich("transfers.create.proposal.body", {
          product: <bdi>{proposal.productName}</bdi>,
          qty: <Qty value={proposal.quantity} unit={proposal.unit} />,
          store: <bdi>{proposal.storeName}</bdi>,
        })}
      </p>
      <p>{t("transfers.create.proposal.check")}</p>
    </Note>
  );
}

function useCreateForm(
  write: TransferWrite<CreateShipmentTransferCommand>,
  start: Draft,
  restored?: Draft,
) {
  const [values, setValues] = useState<Draft>(() => restored ?? start);
  const [errors, setErrors] = useState<CreateErrors>(NO_ERRORS);
  // An edit makes a refusal stale; "no answer" stays (the request may still have been recorded).
  const edit = (patch: (v: Draft) => Draft) => {
    write.clearRefusal();
    setValues(patch);
  };
  return { values, errors, setErrors, edit };
}

export function TransferCreateSheet({
  s,
  write,
  draft,
  panel,
  proposal,
  onClose,
  onCreated,
}: Readonly<{
  s: StockCopy;
  /** The page's write: its held key outlives the sheet (Back, then a restored draft). */
  write: TransferWrite<CreateShipmentTransferCommand>;
  draft: DraftRef;
  panel: string;
  /** RTV-65: the Reorder suggestion this sheet was opened from. */
  proposal: TransferProposal | null;
  onClose: () => void;
  onCreated: (transferId: string) => void;
}>): React.JSX.Element {
  const t = useT();
  const c = useCountsCopy();
  const formId = useId();
  const scope = useOverviewSession();
  const mine = useSourceStores(scope.activeStoreId);
  const form = useDraftForm<Draft>(draft, panel);
  const openedWith = useOpenedWith(write, Boolean(form.restored));
  const [start] = useState(() => startOf(form.restored ? form.restored.from : proposal));
  const { values, errors, setErrors, edit } = useCreateForm(write, start, form.restored);
  const source = values.source || (mine.rows.length === 1 ? (mine.rows[0]?.id ?? "") : "");
  const destinations = useTransferDestinations(scope.tenantId, source);
  const stocks = useLineStocks(
    scope,
    source,
    values.lines.map((l) => l.productId),
  );
  const input = operatorInput({ ...values, source });
  const retry = isUnresolved(write.outcome) && write.holds(input);
  const dirty = isDirty(values, start, retry);
  form.sync(values, dirty);
  const waiting = useRateLimit().active;

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (write.pending || waiting) return;
    // The same request after no answer replays the held key and command: it needs no new read.
    if (retry) {
      await send(() => buildCreateCommand(emptyBuilt()));
      return;
    }
    const built = {
      sourceStoreId: source,
      destinationStoreId: values.destination,
      reason: values.reason,
      lines: values.lines.map((l) => ({
        ...l,
        unit: stocks.get(l.productId)?.onHand?.stockingUnit,
      })),
    };
    const found = withGoneDestination(
      validateCreate(built),
      built.destinationStoreId,
      destinations,
    );
    setErrors(found);
    if (hasCreateErrors(found)) return;
    await send(() => buildCreateCommand(built));
  }

  async function send(build: () => CreateShipmentTransferCommand): Promise<void> {
    await form.track(
      async () => {
        const { outcome, saved } = await write.submit(input, build);
        if (outcome.kind !== "recorded" || !saved) return false;
        form.settle();
        onCreated(saved.id);
        return true;
      },
      () => undefined,
    );
  }

  const busy = write.pending;
  const lineCtx: LineCtx = { s, scope, hasSource: Boolean(source), disabled: busy };
  return (
    <FormSheet
      c={c}
      form={form}
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      title={t("transfers.create.title")}
      initialFocus="select"
      formId={formId}
      submitLabel={retry ? t("transfers.write.retry") : t("transfers.create.submit")}
      submitDisabled={waiting}
    >
      <p className="d-muted">{t("transfers.create.intro")}</p>
      <ProposalNote proposal={values.from} />
      {mine.state === "error" || destinations.failed ? (
        <div className="d-today-readerr" role="alert">
          <Ic name="alert" size="sm" />
          <span>{t("inventory.stores.loadFailed")}</span>
          <button
            type="button"
            className="d-btn d-btn--sm"
            onClick={mine.state === "error" ? mine.retry : destinations.retry}
          >
            {s.retry}
          </button>
        </div>
      ) : null}
      <div className="d-prod-editfields">
        <RefSelect
          label={t("transfers.create.source")}
          required
          value={source}
          options={[
            ["", t("transfers.create.chooseStore")],
            ...mine.rows.map((r) => [r.id, r.name ?? r.id] as const),
          ]}
          error={errors.source ? t(errors.source) : undefined}
          disabled={busy}
          onChange={(id) =>
            edit((v) => ({
              ...v,
              source: id,
              destination: v.destination === id ? "" : v.destination,
            }))
          }
        />
        <RefSelect
          label={t("transfers.create.destination")}
          required
          value={values.destination}
          options={[
            ["", t("transfers.create.chooseStore")],
            ...destinations.options.map((d) => [d.id, d.name] as const),
          ]}
          error={errors.destination ? t(errors.destination) : undefined}
          disabled={busy}
          onChange={(id) => edit((v) => ({ ...v, destination: id }))}
        />
      </div>
      <section className="d-transfer-lines" aria-labelledby={`${formId}-lines`}>
        <h3 id={`${formId}-lines`}>{t("transfers.lines.title")}</h3>
        {values.lines.length === 0 ? (
          <p className="d-muted">{t("transfers.create.noLines")}</p>
        ) : (
          <ul>
            {values.lines.map((line) => (
              <LineCard
                key={line.id}
                ctx={lineCtx}
                line={line}
                stock={stocks.get(line.productId)}
                errors={errors.perLine[line.id]}
                onChange={(patch) =>
                  edit((v) => ({
                    ...v,
                    lines: v.lines.map((l) => (l.id === line.id ? { ...l, ...patch } : l)),
                  }))
                }
                onRemove={() =>
                  edit((v) => ({ ...v, lines: v.lines.filter((l) => l.id !== line.id) }))
                }
              />
            ))}
          </ul>
        )}
        <ErrorLine text={errors.lines ? t(errors.lines) : undefined} />
        {scope.tenantId ? (
          <AddProduct
            tenantId={scope.tenantId}
            lines={values.lines}
            disabled={busy}
            onAdd={(p) =>
              edit((v) => ({
                ...v,
                lines: [...v.lines, newLine(v.nextId, p)],
                nextId: v.nextId + 1,
              }))
            }
          />
        ) : null}
      </section>
      {/* The product search holds its own form, and forms do not nest: the reason and submit
          live in this one, which the sheet's footer button submits. */}
      <form id={formId} onSubmit={(e) => void onSubmit(e)} noValidate className="d-prod-editfields">
        <Field
          label={t("transfers.create.reason")}
          optionalLabel={c.optional}
          hint={t("transfers.create.reasonHelp", { max: REASON_MAX_LENGTH })}
          error={errors.reason ? t(errors.reason) : undefined}
        >
          {(ids) => (
            <span className="d-input d-prod-textarea">
              <textarea
                id={ids.id}
                aria-describedby={ids.describedBy}
                aria-invalid={ids.invalid || undefined}
                rows={2}
                dir="auto"
                value={values.reason}
                disabled={busy}
                onChange={(e) => {
                  const reason = e.target.value;
                  edit((v) => ({ ...v, reason }));
                }}
              />
            </span>
          )}
        </Field>
        <p className="d-muted">{t("transfers.create.effect")}</p>
        <TransferOutcome write={write} input={input} openedWith={openedWith} creating />
      </form>
    </FormSheet>
  );
}
