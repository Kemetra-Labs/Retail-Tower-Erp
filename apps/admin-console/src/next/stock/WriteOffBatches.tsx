import { useT } from "@/i18n";
import type { InventoryStatus } from "@/lib/inventory-queries";
import { normalizeDigits } from "@/lib/purchasingLogic";
import {
  type WriteOffBatch,
  type WriteOffBatchList,
  listWriteOffBatches,
} from "@/lib/write-off-queries";
import {
  type InventoryScope,
  useInventoryPages,
  useStockLocations,
} from "@/stock-core/inventoryRead";
import { inventoryStatusKey } from "@/stock-core/inventoryReadLogic";
import { WRITE_OFFS_KEY } from "@/stock-core/useWriteOffs";
import { type WriteOffLineDraft, scaled } from "@/stock-core/writeOffLogic";
import { useId, useRef } from "react";
import { Mono } from "../panel/Mono";
import { fmtQty } from "../quantity";
import { Button } from "../ui";
import { ErrorLine } from "./transferParts";
import type { WriteOffsCopy } from "./writeOffsCopy";

/**
 * RTV-71 the batches a store manager may name: every batch this store has a record of, with its
 * balances. The figures can be incomplete, so nothing here stops a write-off; it says what does not
 * match and offers the place the batch is recorded in.
 */

/** The batches of one product at one store, page by page. Each batch is listed once. */
function useStoreBatches(scope: InventoryScope, storeId: string, productId: string) {
  const list = useInventoryPages<WriteOffBatch, WriteOffBatchList>({
    // The server narrows the stores by the active store and role.
    queryKey: [
      WRITE_OFFS_KEY,
      "batches",
      scope.tenantId,
      scope.activeStoreId,
      scope.role,
      storeId,
      productId,
    ],
    scope,
    fetchPage: ({ cursor }) => listWriteOffBatches(storeId, productId, cursor),
  });
  // Stock can change between pages, so a batch can come back on a later one.
  const batches = new Map(list.rows.map((batch) => [batch.trackingIdentityId, batch]));
  return { list, batches };
}

interface Places {
  /** Unknown until the store's locations are read. */
  primaryId: string | undefined;
  /** Every other location's name, the inactive ones too. */
  names: ReadonlyMap<string, string>;
  /** The locations a line can name. */
  active: ReadonlySet<string>;
}

function usePlaces(scope: InventoryScope, storeId: string): Places {
  const items = useStockLocations({ scope, storeId }).data?.items ?? [];
  return {
    primaryId: items.find((l) => l.kind === "primary")?.id,
    names: new Map(items.filter((l) => l.kind !== "primary").map((l) => [l.id, l.name])),
    active: new Set(items.filter((l) => l.isActive).map((l) => l.id)),
  };
}

/** The name to show beside a balance: none for the primary location. */
function placeName(c: WriteOffsCopy, places: Places, locationId: string): string | undefined {
  if (places.primaryId === undefined || locationId === places.primaryId) return undefined;
  return places.names.get(locationId) ?? c.otherLocation;
}

/** What a batch has in one location and status. */
function balanceAt(batch: WriteOffBatch, locationId: string, status: InventoryStatus): bigint {
  const found = batch.positions.find(
    (p) => p.stockLocationId === locationId && p.inventoryStatus === status,
  );
  return scaled(found?.quantity ?? "0") ?? 0n;
}

/** The one place a batch is recorded with stock, when a line can name it and has not. */
function otherPlace(
  batch: WriteOffBatch,
  places: Places,
  locationId: string,
  status: InventoryStatus,
) {
  const stocked = batch.positions.filter((p) => (scaled(p.quantity) ?? 0n) > 0n);
  const only = stocked.length === 1 ? stocked[0] : undefined;
  if (!only || !places.active.has(only.stockLocationId)) return undefined;
  return only.stockLocationId === locationId && only.inventoryStatus === status ? undefined : only;
}

function Balances({
  c,
  batch,
  places,
}: Readonly<{
  c: WriteOffsCopy;
  batch: WriteOffBatch;
  places: Places;
}>) {
  const t = useT();
  return (
    <>
      {batch.positions.map((p) => {
        const name = placeName(c, places, p.stockLocationId);
        return (
          <span key={`${p.stockLocationId}-${p.inventoryStatus}`} className="d-muted">
            {" · "}
            {t(inventoryStatusKey(p.inventoryStatus))} <Mono value={fmtQty(p.quantity)} />
            {name ? (
              <>
                {" · "}
                <bdi dir="auto">{name}</bdi>
              </>
            ) : null}
          </span>
        );
      })}
    </>
  );
}

/** What does not match between a line and a batch: nothing there, or more typed than it has. */
function noteOf(c: WriteOffsCopy, chosen: boolean, here: bigint | null, quantity: string) {
  if (here === null) return undefined;
  if (here <= 0n) return { text: c.batchNoneHere, className: "d-muted" };
  const typed = scaled(normalizeDigits(quantity));
  if (!chosen || typed === null || typed <= here) return undefined;
  return { text: c.batchMoreThanHere, className: "d-wo-flag" };
}

/** Puts the line where its batch is recorded. */
function UsePlace({
  c,
  places,
  offer,
  code,
  onChange,
}: Readonly<{
  c: WriteOffsCopy;
  places: Places;
  offer: WriteOffBatch["positions"][number];
  code: string;
  onChange: (patch: Partial<WriteOffLineDraft>) => void;
}>) {
  const t = useT();
  const name = placeName(c, places, offer.stockLocationId);
  return (
    <Button
      size="sm"
      className="d-wo-use"
      onClick={() =>
        onChange({
          status: offer.inventoryStatus,
          locationId: offer.stockLocationId === places.primaryId ? "" : offer.stockLocationId,
        })
      }
    >
      {/* One run of text: it wraps on a phone. */}
      <span>
        {c.batchUse(t(inventoryStatusKey(offer.inventoryStatus)))}
        {name ? (
          <>
            {" · "}
            <bdi dir="auto">{name}</bdi>
          </>
        ) : null}
        {" · "}
        <Mono value={code} />
      </span>
    </Button>
  );
}

function BatchRow({
  c,
  batch,
  places,
  line,
  onChange,
}: Readonly<{
  c: WriteOffsCopy;
  batch: WriteOffBatch;
  places: Places;
  line: WriteOffLineDraft;
  onChange: (patch: Partial<WriteOffLineDraft>) => void;
}>) {
  const noteId = useId();
  const radio = useRef<HTMLInputElement>(null);
  const chosen = line.identityId === batch.trackingIdentityId;
  // The form's "" location is the primary one.
  const locationId = line.locationId || places.primaryId;
  const here = locationId ? balanceAt(batch, locationId, line.status) : null;
  const note = noteOf(c, chosen, here, line.quantity);
  const offer =
    chosen && locationId ? otherPlace(batch, places, locationId, line.status) : undefined;
  return (
    <div>
      <label className="d-check">
        <input
          ref={radio}
          type="radio"
          name={`d-wo-batch-${line.id}`}
          checked={chosen}
          aria-describedby={note ? noteId : undefined}
          onChange={() =>
            onChange({ identityId: batch.trackingIdentityId, identityCode: batch.code })
          }
        />
        <span>
          <Mono value={batch.code} />
          {batch.expiryDate ? (
            <span className="d-muted">
              {" · "}
              {c.batchExpires} <Mono value={batch.expiryDate} />
            </span>
          ) : null}
          <Balances c={c} batch={batch} places={places} />
        </span>
      </label>
      {note ? (
        <p id={noteId} className={note.className}>
          {note.text}
        </p>
      ) : null}
      {offer ? (
        <UsePlace
          c={c}
          places={places}
          offer={offer}
          code={batch.code}
          onChange={(patch) => {
            onChange(patch);
            // The button goes away: the keyboard stays on the batch.
            radio.current?.focus();
          }}
        />
      ) : null}
    </div>
  );
}

/** The chosen batch while the list does not show it, with its code when the form has it. */
export function KeptBatch({
  c,
  complete,
  code,
}: Readonly<{ c: WriteOffsCopy; complete: boolean; code: string | undefined }>) {
  return (
    <>
      {complete ? c.batchCopied : c.batchKept}
      {code ? (
        <>
          {" · "}
          <Mono value={code} />
        </>
      ) : null}
    </>
  );
}

export function WriteOffBatches({
  c,
  scope,
  storeId,
  line,
  disabled,
  onChange,
}: Readonly<{
  c: WriteOffsCopy;
  scope: InventoryScope;
  storeId: string;
  line: WriteOffLineDraft;
  disabled: boolean;
  onChange: (patch: Partial<WriteOffLineDraft>) => void;
}>) {
  const { list, batches } = useStoreBatches(scope, storeId, line.productId);
  const places = usePlaces(scope, storeId);
  // A copied, kept or seeded form can name a batch that is not listed: it must not be chosen unseen.
  const unlisted = Boolean(line.identityId && !batches.has(line.identityId));
  const failed = Boolean(list.error || list.inlineError);
  const complete = !list.isLoading && !failed && !list.hasMore;
  return (
    <fieldset className="d-count-results" disabled={disabled}>
      <legend>{c.batch}</legend>
      {list.isLoading ? <p className="d-muted">{c.stockLoading}</p> : null}
      {[...batches.values()].map((batch) => (
        <BatchRow
          key={batch.trackingIdentityId}
          c={c}
          batch={batch}
          places={places}
          line={line}
          onChange={onChange}
        />
      ))}
      {unlisted ? (
        <label className="d-check">
          <input type="radio" name={`d-wo-batch-${line.id}`} checked readOnly />
          <span>
            <KeptBatch c={c} complete={complete} code={line.identityCode} />
          </span>
        </label>
      ) : null}
      {failed ? (
        <>
          <ErrorLine text={c.batchesFailed} />
          <Button size="sm" onClick={list.retry}>
            {c.retry}
          </Button>
        </>
      ) : null}
      {list.hasMore && !failed ? (
        <Button size="sm" disabled={list.isFetching} onClick={list.loadMore}>
          {c.loadMore}
        </Button>
      ) : null}
      {complete && batches.size === 0 && !unlisted ? (
        <p className="d-muted">{c.noBatchFound}</p>
      ) : null}
      {list.isLoading ? null : <p className="d-muted">{c.batchNote}</p>}
    </fieldset>
  );
}
