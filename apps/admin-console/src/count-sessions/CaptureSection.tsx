/**
 * RT-1425 — blind capture by position (G6-1, decision 830). The counter picks a
 * product of the session, a stock location and a status, and types what is on the
 * shelf; no expected or on-hand quantity is read or shown anywhere on this view.
 * The contract has no read of captured observations before submit, so the list
 * below is only what this visit recorded (the server's echo of each write); the
 * server enforces coverage when the session is submitted.
 *
 * The unit is what the counter counted in: a unit that differs from the product's
 * stocking unit is accepted and flagged `uom_mismatch` at review (no coercion).
 */
import { DetailPanel } from "@/components/DetailPanel";
import { GatedButton } from "@/components/GatedButton";
import { InlineError } from "@/components/InlineError";
import { ListState } from "@/components/ListState";
import { type MessageKey, useT } from "@/i18n";
import { inventoryStatusKey, locationKindKey } from "@/inventory/inventoryLogic";
import { Machine, Quantity } from "@/inventory/parts";
import { type CountSession, recordCountObservations } from "@/lib/count-session-queries";
import type { StockLocation } from "@/lib/inventory-queries";
import { KeyedAttempt } from "@/lib/write-outcome";
import {
  COUNT_STATUSES,
  type CountOutcome,
  type ObservationDraft,
  type ObservationErrors,
  buildObservation,
  mergeObservations,
  settlesAttempt,
  validateObservation,
} from "@/stock-core/countLogic";
import { useCountCommand } from "@/stock-core/useCounts";
import { useRef, useState } from "react";
import { OutcomeBanner, ProductLabel } from "./CountParts";

type Recorded = Readonly<{
  productId: string;
  locationId: string;
  inventoryStatus: string;
  countedQuantity: string;
  stockingUnit: string;
}>;

/** A left-to-right text field for a quantity or a unit, with its inline error. */
function MonoField({
  id,
  label,
  value,
  error,
  inputMode,
  maxLength,
  onChange,
}: Readonly<{
  id: string;
  label: string;
  value: string;
  error: MessageKey | undefined;
  inputMode?: "decimal";
  maxLength?: number;
  onChange: (value: string) => void;
}>) {
  const t = useT();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="input input--mono"
        dir="ltr"
        autoComplete="off"
        inputMode={inputMode}
        maxLength={maxLength}
        value={value}
        aria-invalid={error ? true : undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      <InlineError message={error ? t(error) : undefined} />
    </div>
  );
}

function RecordedList({
  recorded,
  session,
  names,
  locationNames,
}: Readonly<{
  recorded: readonly Recorded[];
  session: CountSession;
  names: ReadonlyMap<string, string>;
  locationNames: ReadonlyMap<string, string>;
}>) {
  const t = useT();
  const covered = new Set(recorded.map((r) => r.productId));
  return (
    <div className="counts__recorded">
      <h3 className="counts__subtitle">{t("counts.capture.recorded")}</h3>
      {recorded.length === 0 ? (
        <ListState state="empty" emptyMessage={t("counts.capture.recordedEmpty")} />
      ) : (
        <ul className="counts__list" data-testid="count-recorded">
          {recorded.map((r, i) => (
            <li key={`${r.productId}-${r.locationId}-${r.inventoryStatus}-${i}`}>
              <ProductLabel id={r.productId} names={names} />
              {" · "}
              <bdi dir="auto">{locationNames.get(r.locationId) ?? r.locationId}</bdi>
              {" · "}
              {t(inventoryStatusKey(r.inventoryStatus))}
              {" · "}
              <Quantity value={r.countedQuantity} /> <Machine value={r.stockingUnit} />
            </li>
          ))}
        </ul>
      )}
      <h3 className="counts__subtitle">{t("counts.capture.coverage")}</h3>
      <ul className="counts__list" data-testid="count-coverage">
        {session.scope.productIds.map((id) => (
          <li key={id}>
            <ProductLabel id={id} names={names} />{" "}
            <span className={covered.has(id) ? "badge badge--success" : "badge badge--warning"}>
              {t(covered.has(id) ? "counts.capture.covered" : "counts.capture.notCovered")}
            </span>
          </li>
        ))}
      </ul>
      <p className="counts__note">{t("counts.capture.coverageNote")}</p>
    </div>
  );
}

export function CaptureSection({
  storeId,
  session,
  names,
  locations,
  locationsFailed,
  onBusyChange,
  index,
}: Readonly<{
  storeId: string;
  session: CountSession;
  names: ReadonlyMap<string, string>;
  /** The store's active stock locations. */
  locations: readonly StockLocation[];
  locationsFailed: boolean;
  /** Tells the page a capture write is in flight, so the cut and submit wait for it. */
  onBusyChange: (busy: boolean) => void;
  index: number;
}>) {
  const t = useT();
  const command = useCountCommand();
  const attempt = useRef(new KeyedAttempt());
  const [draft, setDraft] = useState<ObservationDraft>({
    productId: "",
    locationId: "",
    inventoryStatus: "sellable",
    quantity: "",
    unit: "",
  });
  const [units, setUnits] = useState<Readonly<Record<string, string>>>({});
  const [errors, setErrors] = useState<ObservationErrors>({});
  const [recorded, setRecorded] = useState<readonly Recorded[]>([]);
  const [outcome, setOutcome] = useState<CountOutcome | null>(null);

  const statusChoices = COUNT_STATUSES.map((value) => ({
    value,
    label: t(inventoryStatusKey(value)),
  }));
  const locationNames = new Map(locations.map((l) => [l.id, l.name || l.code]));
  const set = (patch: Partial<ObservationDraft>) => setDraft((d) => ({ ...d, ...patch }));

  const pickProduct = (productId: string) =>
    set({ productId, unit: units[productId] ?? draft.unit });

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const found = validateObservation(draft);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    const submitted = draft;
    const observation = buildObservation(submitted);
    const key = attempt.current.keyFor(JSON.stringify(observation));
    onBusyChange(true);
    const result = await command
      .run(() => recordCountObservations(storeId, session.id, [observation], key))
      .finally(() => onBusyChange(false));
    setOutcome(result);
    if (settlesAttempt(result)) attempt.current.settle();
    if (result.kind !== "ok") return;
    setUnits((u) => ({ ...u, [submitted.productId]: observation.stockingUnit }));
    const echoed = result.data?.observations ?? [observation];
    setRecorded((cur) => mergeObservations(cur, echoed));
    // Clear the quantity only when the counter has not typed a newer one meanwhile.
    setDraft((d) => (d.quantity === submitted.quantity ? { ...d, quantity: "" } : d));
  };

  return (
    <DetailPanel id="count-capture" index={index} title={t("counts.capture.title")}>
      <div className="counts__body">
        <p className="counts__note">{t("counts.capture.sub")}</p>
        <form className="surface__form" onSubmit={submit} noValidate>
          <div className="surface__form-grid">
            <div className="field">
              <label htmlFor="count-product">{t("counts.capture.product")}</label>
              <select
                id="count-product"
                className="input"
                value={draft.productId}
                aria-invalid={errors.product ? true : undefined}
                onChange={(e) => pickProduct(e.target.value)}
              >
                <option value="">{t("counts.capture.choose")}</option>
                {session.scope.productIds.map((id) => (
                  <option key={id} value={id}>
                    {names.get(id) ?? id}
                  </option>
                ))}
              </select>
              <InlineError message={errors.product ? t(errors.product) : undefined} />
            </div>
            <div className="field">
              <label htmlFor="count-location">{t("counts.capture.location")}</label>
              <select
                id="count-location"
                className="input"
                value={draft.locationId}
                aria-invalid={errors.location ? true : undefined}
                onChange={(e) => set({ locationId: e.target.value })}
              >
                <option value="">{t("counts.capture.choose")}</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name || l.code} ({t(locationKindKey(l.kind))})
                  </option>
                ))}
              </select>
              <InlineError message={errors.location ? t(errors.location) : undefined} />
            </div>
            <div className="field">
              <label htmlFor="count-inventory-status">{t("counts.capture.status")}</label>
              <select
                id="count-inventory-status"
                className="input"
                value={draft.inventoryStatus}
                onChange={(e) => set({ inventoryStatus: e.target.value })}
              >
                {statusChoices.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))}
              </select>
            </div>
            <MonoField
              id="count-quantity"
              label={t("counts.capture.quantity")}
              value={draft.quantity}
              error={errors.quantity}
              inputMode="decimal"
              onChange={(quantity) => set({ quantity })}
            />
            <MonoField
              id="count-unit"
              label={t("counts.capture.unit")}
              value={draft.unit}
              error={errors.unit}
              maxLength={32}
              onChange={(unit) => set({ unit })}
            />
          </div>
          {locationsFailed ? (
            <p role="alert" className="counts__note">
              {t("counts.capture.locationsFailed")}
            </p>
          ) : null}
          {outcome?.kind === "ok" ? (
            <output className="counts__ok">{t("counts.capture.saved")}</output>
          ) : null}
          <OutcomeBanner outcome={outcome} title={t("counts.capture.failed")} />
          <GatedButton type="submit" className="btn-primary" busy={command.isPending}>
            {command.isPending ? t("common.loading") : t("counts.capture.submit")}
          </GatedButton>
        </form>
        <RecordedList
          recorded={recorded}
          session={session}
          names={names}
          locationNames={locationNames}
        />
      </div>
    </DetailPanel>
  );
}
