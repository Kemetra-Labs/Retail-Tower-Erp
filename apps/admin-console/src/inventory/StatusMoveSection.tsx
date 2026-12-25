/**
 * RT-436 — the status-disposition action on one product's on-hand page
 * (Sellable -> Damaged, Return inspection -> Sellable / Damaged, and so on),
 * against RT-435 `createStatusMove`. The console owns no inventory rules: it
 * offers the choices the contract allows, sends one strict command with an
 * Idempotency-Key, and shows every backend refusal with its code and
 * request id, in the console's words where it has them, else as sent. Physical on-hand is unchanged by a
 * status move; after a recorded move the on-hand is re-read, not edited.
 *
 * Locations stay hidden in the simple-retailer UX (decision 967): the
 * location field appears only when the store has more than one active
 * location, and an untouched field sends no location (the primary one).
 *
 * Permission: the page mounts this only for the roles the operation accepts
 * (`canMoveStock`); the API remains the authority (a store_manager outside its
 * store scope is refused by it, and the refusal is shown).
 *
 * RT-1016 (v4.0): restyle only. The section is a numbered panel, and the
 * outcome (recorded, rejected, no answer) now reads above the submit button,
 * where the field errors already are; the held key, the command and every
 * message are untouched.
 */
import { Banner } from "@/components/Banner";
import { DetailPanel } from "@/components/DetailPanel";
import { GatedButton } from "@/components/GatedButton";
import { InlineError } from "@/components/InlineError";
import { useT } from "@/i18n";
import type { InventoryReasonCode, OnHand, StockLocation } from "@/lib/inventory-queries";
import { type Doubts, WriteAttempts, doubtReferences, withoutRefusal } from "@/lib/write-attempts";
import { useRef, useState } from "react";
import { inventoryStatusKey, locationKindKey } from "./inventoryLogic";
import { Machine, Unknown } from "./parts";
import {
  type DispositionStatus,
  type KeyedCommand,
  type MoveErrors,
  type MoveOutcome,
  NOTE_MAX_LENGTH,
  buildCommand,
  fromStatusesFor,
  keyFor,
  moveRefusalKey,
  noteRequired,
  reasonKey,
  reasonsFor,
  toStatusesFor,
  validateMove,
} from "./statusMoveLogic";
import { type ReadState, useStockLocations } from "./useInventory";
import type { InventoryScope } from "./useInventory";
import { useStatusMove } from "./useStatusMove";

interface Props {
  scope: InventoryScope;
  storeId: string;
  productId: string;
  onHand: ReadState<OnHand>;
  /** The panel's «0N» position on the page. */
  index?: number;
}

function activeLocations(locations: readonly StockLocation[] | undefined): StockLocation[] {
  return (locations ?? []).filter((l) => l.isActive);
}

/** Besides the last answer: an earlier move of this form may have been recorded. */
function EarlierMove({
  earlier,
}: Readonly<{ earlier: Doubts | undefined }>): React.JSX.Element | null {
  const t = useT();
  if (!earlier) return null;
  return (
    <Banner
      variant="warning"
      message={t("inventory.move.earlier")}
      requestId={doubtReferences(earlier)}
    />
  );
}

function Rejection({ outcome }: Readonly<{ outcome: Extract<MoveOutcome, { kind: "rejected" }> }>) {
  const t = useT();
  // The console's own words when it has them, else the server's, so no reason is hidden.
  const key = moveRefusalKey(outcome);
  const explained =
    outcome.status === 429 && outcome.retryAfter
      ? t("inventory.error.rateLimitedFor", { count: outcome.retryAfter })
      : key && t(key);
  const message =
    explained ?? outcome.message ?? t("inventory.move.rejected.noBody", { status: outcome.status });
  return (
    <div data-testid="move-rejection">
      <Banner
        variant="danger"
        title={t(
          outcome.earlier ? "inventory.move.attemptRefused" : "inventory.move.rejected.title",
        )}
        message={message}
        requestId={outcome.requestId}
      />
      {outcome.code ? (
        <p className="inventory__note">
          {t.rich("inventory.move.rejected.code", { code: <Machine value={outcome.code} /> })}
        </p>
      ) : null}
      <EarlierMove earlier={outcome.earlier} />
    </div>
  );
}

/** The last answer. An unknown one asks for the same move again, or warns once it was changed. */
function MoveResult({
  outcome,
  sameMove,
}: Readonly<{ outcome: MoveOutcome | null; sameMove: boolean }>): React.JSX.Element | null {
  const t = useT();
  if (!outcome) return null;
  if (outcome.kind === "recorded") {
    return (
      <>
        <Banner variant="success" message={t("inventory.move.recorded")} />
        <EarlierMove earlier={outcome.earlier} />
      </>
    );
  }
  if (outcome.kind === "rejected") return <Rejection outcome={outcome} />;
  return (
    <>
      <Banner
        variant="danger"
        message={t(sameMove ? "inventory.move.failed" : "inventory.move.failedChanged")}
        requestId={outcome.requestId}
      />
      <EarlierMove earlier={outcome.earlier} />
    </>
  );
}

export function StatusMoveSection({ scope, storeId, productId, onHand, index }: Readonly<Props>) {
  const t = useT();
  const locations = useStockLocations({ scope, storeId });
  const move = useStatusMove(storeId);
  const attempts = useRef(new WriteAttempts<KeyedCommand>());

  const fromChoices = fromStatusesFor(scope.role);
  const [from, setFrom] = useState<DispositionStatus>(fromChoices[0] ?? "sellable");
  const [to, setTo] = useState<DispositionStatus>("damaged");
  const [reason, setReason] = useState<InventoryReasonCode | "">("damage");
  const [quantity, setQuantity] = useState("");
  const [note, setNote] = useState("");
  const [locationId, setLocationId] = useState("");
  const [errors, setErrors] = useState<MoveErrors>({});
  const [outcome, setOutcome] = useState<MoveOutcome | null>(null);

  const stockingUnit = onHand.data?.stockingUnit;
  const reasons = reasonsFor(from, to);
  const locationChoices = activeLocations(locations.data?.items);
  const showLocation = locationChoices.length > 1;

  const changeFrom = (next: DispositionStatus) => {
    const nextTo = next === to ? (toStatusesFor(next)[0] ?? to) : to;
    setFrom(next);
    setTo(nextTo);
    setReason(reasonsFor(next, nextTo)[0] ?? "");
  };
  const changeTo = (next: DispositionStatus) => {
    setTo(next);
    setReason(reasonsFor(from, next)[0] ?? "");
  };

  const draft = { productId, from, to, reason, quantity, note, locationId, stockingUnit };
  // The key follows the command, so only the unchanged command is a resend of the same move.
  const sameMove = attempts.current.holds(JSON.stringify(buildCommand(draft)));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    // An unknown result stays on screen until a new answer: the move may have been recorded.
    setOutcome(withoutRefusal);
    const found = validateMove(draft);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setOutcome(null);
    const command = buildCommand(draft);
    const { key } = attempts.current.next(JSON.stringify(command), () => keyFor(null, command));
    let result: MoveOutcome;
    try {
      result = await move.mutateAsync({ command, idempotencyKey: key });
    } catch {
      // No response at all (offline, aborted): the result is unknown.
      result = { kind: "failed" };
    }
    setOutcome(attempts.current.settle(result));
    if (result.kind === "recorded") {
      setQuantity("");
      setNote("");
    }
  };

  return (
    <DetailPanel id="inventory-move" index={index} title={t("inventory.move.title")}>
      <div className="inventory__panel-body inventory__move">
        <p className="inventory__note">{t("inventory.move.sub")}</p>
        {stockingUnit ? null : onHand.data ? (
          <Banner variant="warning" message={t("inventory.move.error.unit")} />
        ) : (
          <p className="inventory__note">
            {t("inventory.move.unitUnknown")} <Unknown />
          </p>
        )}
        <form className="surface__form" onSubmit={submit} noValidate>
          <div className="surface__form-grid">
            <div className="field">
              <label htmlFor="move-from">{t("inventory.move.from")}</label>
              <select
                id="move-from"
                className="input"
                value={from}
                onChange={(e) => changeFrom(e.target.value as DispositionStatus)}
              >
                {fromChoices.map((s) => (
                  <option key={s} value={s}>
                    {t(inventoryStatusKey(s))}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="move-to">{t("inventory.move.to")}</label>
              <select
                id="move-to"
                className="input"
                value={to}
                onChange={(e) => changeTo(e.target.value as DispositionStatus)}
              >
                {toStatusesFor(from).map((s) => (
                  <option key={s} value={s}>
                    {t(inventoryStatusKey(s))}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="move-reason">{t("inventory.move.reason")}</label>
              <select
                id="move-reason"
                className="input"
                value={reason}
                aria-invalid={errors.reason ? true : undefined}
                onChange={(e) => setReason(e.target.value as InventoryReasonCode)}
              >
                {reasons.map((r) => (
                  <option key={r} value={r}>
                    {t(reasonKey(r))}
                  </option>
                ))}
              </select>
              <InlineError message={errors.reason ? t(errors.reason) : undefined} />
            </div>
            <div className="field">
              <label htmlFor="move-quantity">
                {t("inventory.move.quantity")}
                {stockingUnit ? (
                  <>
                    {" "}
                    (<Machine value={stockingUnit} />)
                  </>
                ) : null}
              </label>
              <input
                id="move-quantity"
                className="input input--mono"
                dir="ltr"
                inputMode="decimal"
                autoComplete="off"
                value={quantity}
                aria-invalid={errors.quantity ? true : undefined}
                onChange={(e) => setQuantity(e.target.value)}
              />
              <InlineError message={errors.quantity ? t(errors.quantity) : undefined} />
            </div>
            {showLocation ? (
              <div className="field">
                <label htmlFor="move-location">{t("inventory.move.location")}</label>
                <select
                  id="move-location"
                  className="input"
                  value={locationId}
                  onChange={(e) => setLocationId(e.target.value)}
                >
                  <option value="">{t("inventory.move.location.primary")}</option>
                  {locationChoices
                    .filter((l) => l.kind !== "primary")
                    .map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name || l.code} ({t(locationKindKey(l.kind))})
                      </option>
                    ))}
                </select>
              </div>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="move-note">
              {t("inventory.move.note")}
              {noteRequired(reason) ? null : (
                <span className="field__required"> {t("inventory.move.optional")}</span>
              )}
            </label>
            <textarea
              id="move-note"
              className="input"
              rows={2}
              maxLength={NOTE_MAX_LENGTH}
              value={note}
              aria-invalid={errors.note ? true : undefined}
              onChange={(e) => setNote(e.target.value)}
            />
            <InlineError message={errors.note ? t(errors.note) : undefined} />
          </div>
          <MoveResult outcome={outcome} sameMove={sameMove} />
          <div className="inventory__move-submit">
            <GatedButton type="submit" className="btn-primary" disabled={move.isPending}>
              {move.isPending ? t("common.loading") : t("inventory.move.submit")}
            </GatedButton>
            <p className="inventory__note">{t("inventory.move.note.physical")}</p>
          </div>
        </form>
      </div>
    </DetailPanel>
  );
}
