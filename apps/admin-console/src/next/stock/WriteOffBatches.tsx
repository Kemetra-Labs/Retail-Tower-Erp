import { useT } from "@/i18n";
import type { InventoryStatus } from "@/lib/inventory-queries";
import { normalizeDigits } from "@/lib/purchasingLogic";
import { type WriteOffBatch, listWriteOffBatches } from "@/lib/write-off-queries";
import { type InventoryScope, useStockLocations } from "@/stock-core/inventoryRead";
import { inventoryStatusKey } from "@/stock-core/inventoryReadLogic";
import { WRITE_OFFS_KEY } from "@/stock-core/useWriteOffs";
import { type WriteOffLineDraft, scaled } from "@/stock-core/writeOffLogic";
import { useInfiniteQuery } from "@tanstack/react-query";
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
  const read = useInfiniteQuery({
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
    retry: false,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const res = await listWriteOffBatches(storeId, productId, pageParam);
      if (res.status >= 400 || !res.data) throw new Error("batches");
      return res.data;
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  // Stock can change between pages, so a batch can come back on a later one.
  const batches = new Map<string, WriteOffBatch>();
  for (const batch of (read.data?.pages ?? []).flatMap((p) => p.items)) {
    batches.set(batch.trackingIdentityId, batch);
  }
  return { read, batches };
}

interface Places {
  /** Unknown until the store's locations are read. */
  primaryId: string | undefined;
  names: ReadonlyMap<string, string>;
}

/** The store's primary location, and the names of its other active ones. */
function usePlaces(scope: InventoryScope, storeId: string): Places {
  const read = useStockLocations({ scope, storeId });
  const active = (read.data?.items ?? []).filter((l) => l.isActive);
  return {
    primaryId: active.find((l) => l.kind === "primary")?.id,
    names: new Map(active.filter((l) => l.kind !== "primary").map((l) => [l.id, l.name])),
  };
}

/** What a batch has in one location and status. */
function balanceAt(batch: WriteOffBatch, locationId: string, status: InventoryStatus): bigint {
  const found = batch.positions.find(
    (p) => p.stockLocationId === locationId && p.inventoryStatus === status,
  );
  return scaled(found?.quantity ?? "0") ?? 0n;
}

/** The one place a batch is recorded with stock, when it is not the place already chosen. */
function otherPlace(batch: WriteOffBatch, locationId: string, status: InventoryStatus) {
  const stocked = batch.positions.filter((p) => (scaled(p.quantity) ?? 0n) > 0n);
  const only = stocked.length === 1 ? stocked[0] : undefined;
  if (!only) return undefined;
  return only.stockLocationId === locationId && only.inventoryStatus === status ? undefined : only;
}

function Balances({
  batch,
  places,
}: Readonly<{
  batch: WriteOffBatch;
  places: Places;
}>) {
  const t = useT();
  return (
    <>
      {batch.positions.map((p) => {
        const name = places.names.get(p.stockLocationId);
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
  const t = useT();
  const chosen = line.identityId === batch.trackingIdentityId;
  // The form's "" location is the primary one.
  const locationId = line.locationId || places.primaryId;
  const here = locationId ? balanceAt(batch, locationId, line.status) : null;
  const typed = scaled(normalizeDigits(line.quantity));
  const elsewhere = chosen && locationId ? otherPlace(batch, locationId, line.status) : undefined;
  // An inactive location cannot be chosen, so it is not offered.
  const offered =
    elsewhere &&
    (elsewhere.stockLocationId === places.primaryId || places.names.has(elsewhere.stockLocationId));
  const name = elsewhere ? places.names.get(elsewhere.stockLocationId) : undefined;
  return (
    <div>
      <label className="d-check">
        <input
          type="radio"
          name={`d-wo-batch-${line.id}`}
          checked={chosen}
          onChange={() => onChange({ identityId: batch.trackingIdentityId })}
        />
        <span>
          <Mono value={batch.code} />
          {batch.expiryDate ? (
            <span className="d-muted">
              {" · "}
              {c.batchExpires} <Mono value={batch.expiryDate} />
            </span>
          ) : null}
          <Balances batch={batch} places={places} />
        </span>
      </label>
      {here !== null && here <= 0n ? <p className="d-muted">{c.batchNoneHere}</p> : null}
      {chosen && here !== null && typed !== null && typed > here ? (
        <p className="d-wo-flag">{c.batchMoreThanHere}</p>
      ) : null}
      {elsewhere && offered ? (
        <Button
          size="sm"
          onClick={() =>
            onChange({
              status: elsewhere.inventoryStatus,
              locationId:
                elsewhere.stockLocationId === places.primaryId ? "" : elsewhere.stockLocationId,
            })
          }
        >
          {c.batchUse(t(inventoryStatusKey(elsewhere.inventoryStatus)), name)}
        </Button>
      ) : null}
    </div>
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
  const { read, batches } = useStoreBatches(scope, storeId, line.productId);
  const places = usePlaces(scope, storeId);
  // A copied request can name a batch that is not listed: it must not be chosen unseen.
  const unlisted = !read.isLoading && Boolean(line.identityId && !batches.has(line.identityId));
  const complete = read.isSuccess && !read.hasNextPage;
  return (
    <fieldset className="d-count-results" disabled={disabled}>
      <legend>{c.batch}</legend>
      {read.isLoading ? <p className="d-muted">{c.stockLoading}</p> : null}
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
          <span>{complete ? c.batchCopied : c.batchKept}</span>
        </label>
      ) : null}
      {read.isError ? (
        <>
          <ErrorLine text={c.loadFailed} />
          <Button
            size="sm"
            onClick={() => void (batches.size > 0 ? read.fetchNextPage() : read.refetch())}
          >
            {c.retry}
          </Button>
        </>
      ) : null}
      {read.hasNextPage && !read.isError ? (
        <Button
          size="sm"
          disabled={read.isFetchingNextPage}
          onClick={() => void read.fetchNextPage()}
        >
          {c.loadMore}
        </Button>
      ) : null}
      {complete && batches.size === 0 && !unlisted ? (
        <p className="d-muted">{c.noBatchFound}</p>
      ) : null}
      {read.data ? <p className="d-muted">{c.batchNote}</p> : null}
    </fieldset>
  );
}
