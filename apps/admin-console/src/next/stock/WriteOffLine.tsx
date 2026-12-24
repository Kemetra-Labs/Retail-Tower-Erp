import { useT } from "@/i18n";
import type { InventoryStatus } from "@/lib/inventory-queries";
import { normalizeDigits } from "@/lib/purchasingLogic";
import { listSafetyFindings } from "@/lib/tracking-queries";
import { type InventoryScope, useStockLocations } from "@/stock-core/inventoryRead";
import { inventoryStatusKey } from "@/stock-core/inventoryReadLogic";
import type { LineStock } from "@/stock-core/useLineStocks";
import { WRITE_OFFS_KEY } from "@/stock-core/useWriteOffs";
import {
  type LineErrors,
  type LineKind,
  STATUSES,
  type WriteOffLineDraft,
} from "@/stock-core/writeOffLogic";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { Mono } from "../panel/Mono";
import { RefSelect } from "../panel/formParts";
import { fmtQty } from "../quantity";
import { Button, Field, TextInput } from "../ui";
import { BatchChoice } from "./TransferCreateSheet";
import { ErrorLine, QuantityInput } from "./transferParts";
import type { WriteOffsCopy } from "./writeOffsCopy";

/** RTV-30 one product of a new write-off: how much, from which stock, and what happened. */

/** Batch id to code, for this product at this store, from the safety findings. */
function batchesOf(
  findings: Awaited<ReturnType<typeof readFindings>>,
  productId: string,
  storeId: string,
): ReadonlyMap<string, string> {
  const batches = new Map<string, string>();
  for (const f of findings) {
    if (!("identityKind" in f) || f.identityKind !== "batch") continue;
    if (f.tenantProductRef !== productId) continue;
    const here = "storeId" in f ? f.storeId === storeId : f.storeIds.includes(storeId);
    if (here) batches.set(f.trackingIdentityId, f.identityCode);
  }
  return batches;
}

async function readFindings() {
  const res = await listSafetyFindings();
  if (res.status >= 400 || !res.data) throw new Error("findings");
  return res.data.findings;
}

/** The batch list a store manager may read: expired, near-expiry and held batches of this store. */
function FoundBatches({
  c,
  scope,
  storeId,
  line,
  disabled,
  onChoose,
}: Readonly<{
  c: WriteOffsCopy;
  scope: InventoryScope;
  storeId: string;
  line: WriteOffLineDraft;
  disabled: boolean;
  onChoose: (identityId: string) => void;
}>) {
  const read = useQuery({
    // The server narrows findings by the active store and role.
    queryKey: [WRITE_OFFS_KEY, "batches", scope.tenantId, scope.activeStoreId, scope.role],
    retry: false,
    queryFn: readFindings,
  });
  const batches = batchesOf(read.data ?? [], line.productId, storeId);
  // A copied request can name a batch that is no longer found: it must not be chosen unseen.
  const unlisted = !read.isLoading && Boolean(line.identityId && !batches.has(line.identityId));
  return (
    <fieldset className="d-count-results" disabled={disabled}>
      <legend>{c.batch}</legend>
      {read.isLoading ? <p className="d-muted">{c.stockLoading}</p> : null}
      {[...batches].map(([id, code]) => (
        <label key={id} className="d-check">
          <input
            type="radio"
            name={`d-wo-batch-${line.id}`}
            checked={line.identityId === id}
            onChange={() => onChoose(id)}
          />
          <span>
            <Mono value={code} />
          </span>
        </label>
      ))}
      {unlisted ? (
        <label className="d-check">
          <input type="radio" name={`d-wo-batch-${line.id}`} checked readOnly />
          <span>{c.batchCopied}</span>
        </label>
      ) : null}
      {read.isError ? (
        <>
          <ErrorLine text={c.loadFailed} />
          <Button size="sm" onClick={() => void read.refetch()}>
            {c.retry}
          </Button>
        </>
      ) : null}
      {read.isSuccess && !unlisted ? (
        <p className="d-muted">{batches.size > 0 ? c.askOwnerForBatch : c.noBatchFound}</p>
      ) : null}
    </fieldset>
  );
}

/** Shown only when the store has more than its primary location. */
function LocationChoice({
  c,
  scope,
  storeId,
  value,
  disabled,
  onChange,
}: Readonly<{
  c: WriteOffsCopy;
  scope: InventoryScope;
  storeId: string;
  value: string;
  disabled: boolean;
  onChange: (id: string) => void;
}>) {
  const read = useStockLocations({ scope, storeId });
  const active = (read.data?.items ?? []).filter((l) => l.isActive);
  const others = active.filter((l) => l.kind !== "primary");
  const chosen = active.find((l) => l.id === value);
  const gone = value !== "" && read.data !== undefined && !chosen;
  // A copy names the primary location by id; the form's own word for it is "none chosen".
  const isPrimary = chosen?.kind === "primary";
  useEffect(() => {
    if (isPrimary) onChange("");
  }, [isPrimary, onChange]);
  if (read.error) return <ErrorLine text={c.loadFailed} />;
  if (others.length === 0 && !gone) return null;
  return (
    <RefSelect
      label={c.location}
      value={isPrimary ? "" : value}
      options={[
        ["", c.primaryLocation],
        ...others.map((l) => [l.id, l.name] as const),
        ...(gone ? [[value, c.locationGone] as const] : []),
      ]}
      error={gone ? c.locationGone : undefined}
      disabled={disabled}
      onChange={onChange}
    />
  );
}

/** Exact comparison of two quantity texts (up to 4 decimals), without `Number()`. */
function scaled(value: string): bigint | null {
  const found = /^(-?)(\d+)(?:\.(\d{1,4})\d*)?$/.exec(value);
  if (!found) return null;
  const n = BigInt(`${found[2]}${(found[3] ?? "").padEnd(4, "0")}`);
  return found[1] ? -n : n;
}

function Figures({
  c,
  stock,
  storeId,
  status,
  quantity,
}: Readonly<{
  c: WriteOffsCopy;
  stock: LineStock | undefined;
  storeId: string;
  status: InventoryStatus;
  quantity: string;
}>) {
  const t = useT();
  if (!storeId) return <p className="d-muted">{c.chooseStoreFirst}</p>;
  if (!stock || stock.fetching || stock.state === "loading") {
    return <p className="d-muted">{c.stockLoading}</p>;
  }
  if (stock.failed || !stock.onHand) {
    return (
      <>
        <ErrorLine text={c.onHandFailed} />
        <Button size="sm" onClick={stock.retry}>
          {c.retry}
        </Button>
      </>
    );
  }
  const { stockingUnit, statusQuantities } = stock.onHand;
  if (!stockingUnit?.trim()) return <p className="d-muted">{c.noUnit}</p>;
  const here = statusQuantities.find((q) => q.inventoryStatus === status)?.quantity ?? "0";
  const typed = scaled(normalizeDigits(quantity));
  const held = scaled(here);
  return (
    <>
      <dl className="d-stock-meta">
        <div>
          <dt>{c.unit}</dt>
          <dd>
            <Mono value={stockingUnit} />
          </dd>
        </div>
        {statusQuantities.map((q) => (
          <div key={q.inventoryStatus}>
            <dt>
              {c.onHand} · {t(inventoryStatusKey(q.inventoryStatus))}
            </dt>
            <dd>
              <Mono value={fmtQty(q.quantity)} />
            </dd>
          </div>
        ))}
      </dl>
      {typed !== null && held !== null && typed > held ? (
        <p className="d-wo-flag">{c.moreThanOnHand}</p>
      ) : null}
    </>
  );
}

function Quantity({
  label,
  error,
  ...input
}: Readonly<{
  label: string;
  error: string | undefined;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}>) {
  return (
    <Field label={label} error={error} required>
      {(ids) => <QuantityInput ids={ids} {...input} />}
    </Field>
  );
}

export const lineErrorText = (c: WriteOffsCopy, errors: LineErrors | undefined) => ({
  quantity:
    errors?.quantity &&
    (errors.quantity === "required" ? c.errors.quantity : c.errors.quantityInvalid),
  reason:
    errors?.reason && (errors.reason === "required" ? c.errors.reason : c.errors.tooLong(500)),
  at:
    errors?.at &&
    { required: c.errors.time, future: c.errors.future, tooOld: c.errors.tooOld }[errors.at],
});

export function WriteOffLine({
  c,
  scope,
  storeId,
  line,
  stock,
  errors,
  serverError,
  listsBatches,
  common,
  disabled,
  onChange,
  onRemove,
}: Readonly<{
  c: WriteOffsCopy;
  scope: InventoryScope;
  storeId: string;
  line: WriteOffLineDraft;
  stock: LineStock | undefined;
  errors: LineErrors | undefined;
  serverError: React.ReactNode;
  /** Owner and tenant admin may list every batch of a product. */
  listsBatches: boolean;
  common: { reason: string; at: string };
  disabled: boolean;
  onChange: (patch: Partial<WriteOffLineDraft>) => void;
  onRemove: () => void;
}>): React.JSX.Element {
  const t = useT();
  const said = lineErrorText(c, errors);
  const unit = stock?.onHand?.stockingUnit?.trim();
  return (
    <li className="d-wo-line">
      <div className="d-wo-linehead">
        <bdi dir="auto">{line.name}</bdi>
        <Button size="sm" variant="text" disabled={disabled} onClick={onRemove}>
          {c.remove(line.name)}
        </Button>
      </div>
      {serverError}
      <ErrorLine text={errors?.duplicate ? c.errors.duplicate : undefined} />
      <Figures
        c={c}
        stock={stock}
        storeId={storeId}
        status={line.status}
        quantity={line.quantity}
      />
      <ErrorLine text={errors?.unit && stock?.onHand ? c.errors.unit : undefined} />
      <div className="d-prod-editfields">
        <RefSelect
          label={c.status}
          value={line.status}
          options={STATUSES.map((s) => [s, t(inventoryStatusKey(s))] as const)}
          disabled={disabled}
          onChange={(status) => onChange({ status: status as InventoryStatus })}
        />
        <RefSelect
          label={c.kind}
          value={line.kind}
          options={[
            ["event", c.kinds.event],
            ["counted_shortage", c.kinds.counted_shortage],
          ]}
          disabled={disabled}
          onChange={(kind) => onChange({ kind: kind as LineKind })}
        />
        <Quantity
          label={unit ? `${c.quantity} (${unit})` : c.quantity}
          error={said.quantity}
          value={line.quantity}
          disabled={disabled}
          onChange={(quantity) => onChange({ quantity })}
        />
        {storeId ? (
          <LocationChoice
            c={c}
            scope={scope}
            storeId={storeId}
            value={line.locationId}
            disabled={disabled}
            onChange={(locationId) => onChange({ locationId })}
          />
        ) : null}
      </div>
      {line.trackingMode === "batch" && storeId ? (
        <>
          {listsBatches ? (
            <BatchChoice
              scope={scope}
              line={{ ...line, unit: undefined }}
              error={undefined}
              disabled={disabled}
              onChoose={(identityId) => onChange({ identityId })}
            />
          ) : (
            <FoundBatches
              c={c}
              scope={scope}
              storeId={storeId}
              line={line}
              disabled={disabled}
              onChoose={(identityId) => onChange({ identityId })}
            />
          )}
          <ErrorLine text={errors?.identity ? c.errors.batch : undefined} />
        </>
      ) : null}
      <label className="d-check">
        <input
          type="checkbox"
          checked={line.reason !== null}
          disabled={disabled}
          onChange={(e) => onChange({ reason: e.target.checked ? common.reason : null })}
        />
        <span>{c.ownReason}</span>
      </label>
      {line.reason !== null ? (
        <Field label={c.reason} error={said.reason} required>
          {(f) => (
            <TextInput
              id={f.id}
              aria-describedby={f.describedBy}
              invalid={f.invalid}
              dir="auto"
              value={line.reason ?? ""}
              disabled={disabled}
              onChange={(e) => onChange({ reason: e.target.value })}
            />
          )}
        </Field>
      ) : null}
      <label className="d-check">
        <input
          type="checkbox"
          checked={line.at !== null}
          disabled={disabled}
          onChange={(e) => onChange({ at: e.target.checked ? common.at : null })}
        />
        <span>{c.ownTime}</span>
      </label>
      {line.at !== null ? (
        <Field label={c.lostAt} error={said.at} required>
          {(f) => (
            <TextInput
              id={f.id}
              aria-describedby={f.describedBy}
              invalid={f.invalid}
              type="datetime-local"
              dir="ltr"
              value={line.at ?? ""}
              disabled={disabled}
              onChange={(e) => onChange({ at: e.target.value })}
            />
          )}
        </Field>
      ) : null}
    </li>
  );
}
