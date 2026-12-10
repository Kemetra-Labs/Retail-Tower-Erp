import { useOverviewSession } from "@/attention/useOverviewPanels";
import { useProductPicker } from "@/catalog-core/useProductPicker";
import { type MessageKey, useT } from "@/i18n";
import type { CatalogProduct } from "@/lib/catalog-queries";
import type { CreateShipmentTransferCommand, TrackingIdentity } from "@/lib/inventory-queries";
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
  refusalOf,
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
import { Button, Field } from "../ui";
import { PickerNotice, SearchRow } from "./ProductFind";
import type { StockCopy } from "./copy";
import { Mono } from "./countParts";
import { useCountsCopy } from "./countsCopy";

/**
 * RT-1755 (W3a) "New transfer" (`?panel=transfer-new` on Stock > Transfers), as the classic drawer
 * (RT-1515 PR 2): a source store from the caller's stores, a destination from every other ACTIVE
 * store of the tenant (a store-limited caller may send anywhere: the tenant's store list, not the
 * caller's), 1 to 100 lines found with the shared product picker (a batch product names its batch),
 * each showing the source store's Physical and Sellable on-hand and its stocking unit, and an
 * optional reason. It records a Draft: nothing moves until it is approved. The Idempotency-Key
 * follows what the operator chose (never the live stocking-unit read), and the page holds it, so a
 * retry after no answer, also after Back, replays the same request. A refusal reads by its code.
 */

interface Draft {
  source: string;
  destination: string;
  reason: string;
  lines: LineDraft[];
  nextId: number;
}

const EMPTY: Draft = { source: "", destination: "", reason: "", lines: [], nextId: 1 };
const NO_ERRORS: CreateErrors = { perLine: {} };

function ErrorLine({ text }: Readonly<{ text: string | undefined }>) {
  if (!text) return null;
  return (
    <p className="d-count-err" role="alert">
      <Ic name="alert" size="sm" />
      <span>{text}</span>
    </p>
  );
}

function ProductResults({
  q,
  tenantId,
  disabled,
  onAdd,
}: Readonly<{
  q: string;
  tenantId: string;
  disabled: boolean;
  onAdd: (p: CatalogProduct) => void;
}>) {
  const t = useT();
  const picker = useProductPicker(tenantId, q);
  if (picker.isLoading || picker.error || picker.products.length === 0) {
    return <PickerNotice picker={picker} retryKey="catalog.picker.retry" />;
  }
  return (
    <>
      {picker.hasMore ? <p className="d-muted">{t("catalog.picker.more")}</p> : null}
      <ul className="d-transfer-results" aria-label={t("transfers.create.addProduct")}>
        {picker.products.map((p) => (
          <li key={p.productId}>
            <bdi dir="auto">{p.name}</bdi>
            {p.primarySku ? <Mono value={p.primarySku} /> : null}
            <Button size="sm" disabled={disabled} onClick={() => onAdd(p)}>
              {t("transfers.create.addLine", { name: p.name })}
            </Button>
          </li>
        ))}
      </ul>
    </>
  );
}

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
      {q ? <ProductResults q={q} tenantId={tenantId} disabled={disabled} onAdd={choose} /> : null}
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
          <Mono value={quantity} />
        </dd>
      </div>
      <div>
        <dt>{t("transfers.create.stock.sellable")}</dt>
        <dd>
          <Mono value={sellableQuantity} />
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
function BatchChoice({
  scope,
  line,
  error,
  disabled,
  onChoose,
}: Readonly<{
  scope: InventoryScope;
  line: LineDraft;
  error: MessageKey | undefined;
  disabled: boolean;
  onChoose: (identityId: string) => void;
}>) {
  const t = useT();
  const list = useTransferIdentities(scope, line.productId);
  const note = identityNote(list);
  return (
    <fieldset className="d-count-results" disabled={disabled}>
      <legend>{t("transfers.create.identity")}</legend>
      {note ? <p className="d-muted">{t(note)}</p> : null}
      {list.rows
        .filter((i) => i.kind === "batch")
        .map((i) => (
          <label key={i.id} className="d-check">
            <input
              type="radio"
              name={`d-transfer-batch-${line.id}`}
              checked={line.identityId === i.id}
              onChange={() => onChoose(i.id)}
            />
            <span>
              <Mono value={i.code} />
            </span>
          </label>
        ))}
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
          <span className="d-input">
            <input
              id={ids.id}
              aria-describedby={ids.describedBy}
              aria-invalid={ids.invalid || undefined}
              dir="ltr"
              inputMode="decimal"
              autoComplete="off"
              value={line.quantity}
              disabled={disabled}
              onChange={(e) => onChange({ quantity: e.target.value })}
            />
          </span>
        )}
      </Field>
      <ErrorLine text={errors?.duplicate ? t(errors.duplicate) : undefined} />
    </li>
  );
}

/**
 * The last answer. One given while this sheet is open always shows (a lost answer stays after an
 * edit, as classic). One left from before the sheet opened shows only while it describes this
 * input (a draft restored after Back), so a fresh sheet never shows an old notice.
 */
function Outcome({
  write,
  input,
  openedWith,
}: Readonly<{
  write: TransferWrite<CreateShipmentTransferCommand>;
  input: unknown;
  openedWith: TransferWrite<CreateShipmentTransferCommand>["outcome"];
}>) {
  const t = useT();
  const outcome = write.outcome;
  if (!outcome || outcome.kind === "recorded") return null;
  if (outcome === openedWith && !write.holds(input)) return null;
  if (outcome.kind === "failed") return <ErrorLine text={t("transfers.write.failed")} />;
  const refusal = refusalOf(outcome);
  const message = refusal.wait
    ? t("transfers.write.error.rateLimitedFor", { count: refusal.wait })
    : t(refusal.key);
  return (
    <div className="d-count-err" role="alert" data-testid="transfer-write-refusal">
      <Ic name="alert" size="sm" />
      <span>
        {message}
        {refusal.unknownCode ? (
          <>
            {" "}
            <Mono value={refusal.unknownCode} />
          </>
        ) : null}
        {outcome.requestId ? (
          <>
            {" "}
            <Mono value={outcome.requestId} />
          </>
        ) : null}
      </span>
    </div>
  );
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

function isDirty(v: Draft): boolean {
  return Boolean(v.source || v.destination || v.reason.trim() || v.lines.length > 0);
}

function useCreateForm(write: TransferWrite<CreateShipmentTransferCommand>, restored?: Draft) {
  const [values, setValues] = useState<Draft>(() => restored ?? EMPTY);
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
  onClose,
  onCreated,
}: Readonly<{
  s: StockCopy;
  /** The page's write: its held key outlives the sheet (Back, then a restored draft). */
  write: TransferWrite<CreateShipmentTransferCommand>;
  draft: DraftRef;
  panel: string;
  onClose: () => void;
  onCreated: (transferId: string) => void;
}>): React.JSX.Element {
  const t = useT();
  const c = useCountsCopy();
  const formId = useId();
  const scope = useOverviewSession();
  const mine = useSourceStores(scope.activeStoreId);
  const form = useDraftForm<Draft>(draft, panel);
  const { values, errors, setErrors, edit } = useCreateForm(write, form.restored);
  const [openedWith] = useState(write.outcome);
  const source = values.source || (mine.rows.length === 1 ? (mine.rows[0]?.id ?? "") : "");
  const destinations = useTransferDestinations(scope.tenantId, source);
  const stocks = useLineStocks(
    scope,
    source,
    values.lines.map((l) => l.productId),
  );
  form.sync(values, isDirty(values));
  const input = operatorInput({ ...values, source });
  const retry = write.outcome?.kind === "failed" && write.holds(input);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (write.pending) return;
    const built = {
      sourceStoreId: source,
      destinationStoreId: values.destination,
      reason: values.reason,
      lines: values.lines.map((l) => ({
        ...l,
        unit: stocks.get(l.productId)?.onHand?.stockingUnit,
      })),
    };
    const found = validateCreate(built);
    setErrors(found);
    if (hasCreateErrors(found)) return;
    await form.track(
      async () => {
        const { outcome, transfer } = await write.submit(input, () => buildCreateCommand(built));
        if (outcome.kind !== "recorded" || !transfer) return false;
        form.settle();
        onCreated(transfer.id);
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
      dirty={isDirty(values)}
      busy={busy}
      onClose={onClose}
      title={t("transfers.create.title")}
      initialFocus="select"
      formId={formId}
      submitLabel={retry ? t("transfers.write.retry") : t("transfers.create.submit")}
      submitDisabled={false}
    >
      <p className="d-muted">{t("transfers.create.intro")}</p>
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
        <Outcome write={write} input={input} openedWith={openedWith} />
      </form>
    </FormSheet>
  );
}
