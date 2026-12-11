import { type MessageKey, useT } from "@/i18n";
import { type CountSession, recordCountObservations } from "@/lib/count-session-queries";
import type { StockLocation } from "@/lib/inventory-queries";
import {
  COUNT_STATUSES,
  type ObservationDraft,
  type ObservationErrors,
  buildObservation,
  mergeObservations,
  validateObservation,
} from "@/stock-core/countLogic";
import { inventoryStatusKey, locationKindKey } from "@/stock-core/inventoryReadLogic";
import { useKeyedCountCommand } from "@/stock-core/useCounts";
import { useCallback, useId, useMemo, useState } from "react";
import { RefSelect, useFocusFirstInvalid } from "../panel/formParts";
import { fmtQty } from "../quantity";
import { Panel } from "../today/parts";
import { Button, Field, TextInput } from "../ui";
import { CaptureFind } from "./ProductFind";
import { CountOutcomeLine, Mono, NameOrRef } from "./countParts";
import type { CountsCopy } from "./countsCopy";

/**
 * RT-1753 (W1) blind capture by position, as the classic screen (RT-1425, G6-1): a product of the
 * session, an active stock location, a status, the counted quantity and the unit counted in. No
 * expected or on-hand quantity is read or shown. The contract has no read of captured lines before
 * submit, so "recorded" is only what this page recorded (the server's echo of each write); the
 * server checks coverage at submit. One Idempotency-Key per line: a lost answer keeps it, so
 * Record again replays the same line; a duplicate or refused line shows the classic message.
 */

type Recorded = Readonly<{
  productId: string;
  locationId: string;
  inventoryStatus: string;
  countedQuantity: string;
  stockingUnit: string;
}>;

const START: ObservationDraft = {
  productId: "",
  locationId: "",
  inventoryStatus: "sellable",
  quantity: "",
  unit: "",
};

function MonoInput({
  label,
  value,
  error,
  decimal,
  maxLength,
  disabled,
  onChange,
}: Readonly<{
  label: string;
  value: string;
  error?: string;
  decimal?: boolean;
  maxLength?: number;
  disabled: boolean;
  onChange: (v: string) => void;
}>): React.JSX.Element {
  return (
    <Field label={label} error={error} required>
      {(ids) => (
        <TextInput
          id={ids.id}
          aria-describedby={ids.describedBy}
          invalid={ids.invalid}
          className="d-mono"
          dir="ltr"
          autoComplete="off"
          inputMode={decimal ? "decimal" : undefined}
          maxLength={maxLength}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

/** One recorded line: product, place, status, then the quantity and unit as counted. */
function RecordedLine({
  line,
  names,
  place,
}: Readonly<{ line: Recorded; names: ReadonlyMap<string, string>; place: string }>) {
  const t = useT();
  return (
    <li>
      <NameOrRef id={line.productId} name={names.get(line.productId)} />
      <span className="d-muted"> · </span>
      <bdi dir="auto">{place}</bdi>
      <span className="d-muted"> · {t(inventoryStatusKey(line.inventoryStatus))} · </span>
      <Mono value={`${fmtQty(line.countedQuantity)} ${line.stockingUnit}`} />
    </li>
  );
}

function RecordedList({
  c,
  recorded,
  session,
  names,
  locationNames,
}: Readonly<{
  c: CountsCopy;
  recorded: readonly Recorded[];
  session: CountSession;
  names: ReadonlyMap<string, string>;
  locationNames: ReadonlyMap<string, string>;
}>): React.JSX.Element {
  const t = useT();
  const covered = new Set(recorded.map((r) => r.productId));
  return (
    <div className="d-count-recorded">
      <h3>{t("counts.capture.recorded")}</h3>
      {recorded.length === 0 ? (
        <p className="d-muted">{t("counts.capture.recordedEmpty")}</p>
      ) : (
        <ul data-testid="count-recorded">
          {recorded.map((r, i) => (
            <RecordedLine
              key={`${r.productId}-${r.locationId}-${r.inventoryStatus}-${i}`}
              line={r}
              names={names}
              place={locationNames.get(r.locationId) ?? r.locationId}
            />
          ))}
        </ul>
      )}
      <p className="d-muted">{c.recordedNote}</p>
      <h3>{t("counts.capture.coverage")}</h3>
      <ul data-testid="count-coverage">
        {session.scope.productIds.map((id) => (
          <li key={id}>
            <NameOrRef id={id} name={names.get(id)} />{" "}
            <span className={covered.has(id) ? "d-count-tag d-count-tag--ok" : "d-count-tag"}>
              {t(covered.has(id) ? "counts.capture.covered" : "counts.capture.notCovered")}
            </span>
          </li>
        ))}
      </ul>
      <p className="d-muted">{t("counts.capture.coverageNote")}</p>
    </div>
  );
}

function useCaptureForm() {
  const [draft, setDraft] = useState<ObservationDraft>(START);
  const [units, setUnits] = useState<Readonly<Record<string, string>>>({});
  const [errors, setErrors] = useState<ObservationErrors>({});
  const set = (patch: Partial<ObservationDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const pickProduct = useCallback(
    (productId: string) => setDraft((d) => ({ ...d, productId, unit: units[productId] ?? d.unit })),
    [units],
  );
  return { draft, setDraft, units, setUnits, errors, setErrors, set, pickProduct };
}

export function CountCapture({
  c,
  tenantId,
  session,
  names,
  locations,
  locationsFailed,
  onBusyChange,
}: Readonly<{
  c: CountsCopy;
  /** The tenant the product search reads; null hides the search (the list still works). */
  tenantId: string | null;
  session: CountSession;
  names: ReadonlyMap<string, string>;
  /** The store's active stock locations. */
  locations: readonly StockLocation[];
  locationsFailed: boolean;
  onBusyChange: (busy: boolean) => void;
}>): React.JSX.Element {
  const t = useT();
  const formId = useId();
  const f = useCaptureForm();
  const run = useKeyedCountCommand();
  const focusInvalid = useFocusFirstInvalid(formId);
  const [recorded, setRecorded] = useState<readonly Recorded[]>([]);
  const [savedOnce, setSavedOnce] = useState(false);
  const locationNames = new Map(locations.map((l) => [l.id, l.name || l.code]));
  const err = (key: MessageKey | undefined) => (key ? t(key) : undefined);
  const choose = t("counts.capture.choose");
  const scopeIds = useMemo(() => new Set(session.scope.productIds), [session.scope.productIds]);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (run.running()) return;
    const found = validateObservation(f.draft);
    f.setErrors(found);
    setSavedOnce(false);
    if (Object.keys(found).length > 0) {
      focusInvalid();
      return;
    }
    const submitted = f.draft;
    const observation = buildObservation(submitted);
    onBusyChange(true);
    const result = await run
      .go(JSON.stringify(observation), (key) =>
        recordCountObservations(session.storeId, session.id, [observation], key),
      )
      .finally(() => onBusyChange(false));
    if (result?.kind !== "ok") return;
    setSavedOnce(true);
    f.setUnits((u) => ({ ...u, [submitted.productId]: observation.stockingUnit }));
    const echoed = result.data?.observations ?? [observation];
    setRecorded((cur) => mergeObservations(cur, echoed));
    // Clear the quantity only when the counter has not typed a newer one meanwhile.
    f.setDraft((d) => (d.quantity === submitted.quantity ? { ...d, quantity: "" } : d));
  }

  return (
    <Panel id="d-count-capture-h" title={t("counts.capture.title")}>
      <div className="d-count-body">
        <p className="d-muted">{t("counts.capture.sub")}</p>
        {tenantId ? (
          <CaptureFind
            c={c}
            tenantId={tenantId}
            scopeIds={scopeIds}
            selectedId={f.draft.productId}
            disabled={run.isPending}
            onPick={f.pickProduct}
          />
        ) : null}
        <form id={formId} onSubmit={(e) => void onSubmit(e)} noValidate className="d-count-form">
          <RefSelect
            required
            label={t("counts.capture.product")}
            value={f.draft.productId}
            error={err(f.errors.product)}
            disabled={run.isPending}
            options={[
              ["", choose],
              ...session.scope.productIds.map((id) => [id, names.get(id) ?? id] as const),
            ]}
            onChange={f.pickProduct}
          />
          <RefSelect
            required
            label={t("counts.capture.location")}
            value={f.draft.locationId}
            error={err(f.errors.location)}
            disabled={run.isPending}
            options={[
              ["", choose],
              ...locations.map(
                (l) => [l.id, `${l.name || l.code} (${t(locationKindKey(l.kind))})`] as const,
              ),
            ]}
            onChange={(locationId) => f.set({ locationId })}
          />
          <RefSelect
            label={t("counts.capture.status")}
            value={f.draft.inventoryStatus}
            disabled={run.isPending}
            options={COUNT_STATUSES.map((v) => [v, t(inventoryStatusKey(v))] as const)}
            onChange={(inventoryStatus) => f.set({ inventoryStatus })}
          />
          <MonoInput
            label={t("counts.capture.quantity")}
            value={f.draft.quantity}
            error={err(f.errors.quantity)}
            decimal
            disabled={run.isPending}
            onChange={(quantity) => f.set({ quantity })}
          />
          <MonoInput
            label={t("counts.capture.unit")}
            value={f.draft.unit}
            error={err(f.errors.unit)}
            maxLength={32}
            disabled={run.isPending}
            onChange={(unit) => f.set({ unit })}
          />
          <div className="d-count-formfoot">
            {locationsFailed ? (
              <p role="alert" className="d-count-err">
                {t("counts.capture.locationsFailed")}
              </p>
            ) : null}
            {savedOnce ? <output className="d-count-ok">{t("counts.capture.saved")}</output> : null}
            <CountOutcomeLine outcome={run.outcome} title={t("counts.capture.failed")} />
            <Button
              type="submit"
              variant="primary"
              disabled={run.isPending}
              aria-busy={run.isPending || undefined}
            >
              {t("counts.capture.submit")}
            </Button>
          </div>
        </form>
        <RecordedList
          c={c}
          recorded={recorded}
          session={session}
          names={names}
          locationNames={locationNames}
        />
      </div>
    </Panel>
  );
}
