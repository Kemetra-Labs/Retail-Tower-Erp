/**
 * RTV-156 the reads behind Insights › Day close, all of them reads the Console already makes, for
 * the scope header's store and one business day. One query under `day-close`, keyed with the
 * tenant, store and day, on view load, day change and Refresh only, never on a timer. The order is
 * part of the answer: the tills are read first, so a sale a till reports as sent is already with
 * the server when the sales are read. A read that fails is "failed", never an answer.
 */
import { canSeeSystemDetail } from "@/context/effectiveRole";
import { consoleGetCashDifferences } from "@/lib/cash-differences-queries";
import type { CashDifferences, StoreCashDifferences } from "@/lib/cash-differences-queries";
import type { ClosesRead, Source, TillsRead } from "@/lib/dayCloseLogic";
import { consoleListDeviceHealth } from "@/lib/device-health-queries";
import { consoleListQuarantinedSales } from "@/lib/sale-quarantine-queries";
import { type SalesSummary, consoleGetSalesSummary } from "@/lib/sales-summary-queries";
import { consoleListShiftCloses } from "@/lib/shift-close-queries";
import { dayAfter, zonedDayStartIso } from "@/lib/shiftCloseDates";
import type { InventoryScope } from "@/stock-core/inventoryRead";
import { useQuery } from "@tanstack/react-query";

type SalesKpis = SalesSummary["stores"][number]["days"][number]["kpis"];

/** The contracts' largest page: a store with more reads as not known. */
const PAGE = 200;

/** One answer, or "failed": a refusal, an error status and a lost connection alike. */
async function answer<T, S>(
  read: () => Promise<{ status: number; data?: T }>,
  map: (data: T) => S,
): Promise<Source<S>> {
  try {
    const res = await read();
    return res.status === 200 && res.data !== undefined
      ? { state: "ok", data: map(res.data) }
      : { state: "failed" };
  } catch {
    return { state: "failed" };
  }
}

interface Ask {
  storeId: string;
  date: string;
  /** Sync, posting and quarantine are system detail. */
  system: boolean;
}

const storeRow =
  (storeId: string) =>
  (c: CashDifferences): StoreCashDifferences | null =>
    c.stores.find((s) => s.storeRef === storeId) ?? null;

/**
 * A revoked or retired till may have left sales behind. The unfiltered list has the revoked ones;
 * retired ones are only listed when asked for.
 */
async function readTills(storeId: string): Promise<Source<TillsRead>> {
  const list = (trust?: "retired") =>
    answer(
      () =>
        consoleListDeviceHealth({
          store_id: storeId,
          page_size: PAGE,
          ...(trust ? { trust_state: trust } : {}),
        }),
      (page): TillsRead => ({ devices: page.items, more: Boolean(page.nextCursor) }),
    );
  const [current, retired] = await Promise.all([list(), list("retired")]);
  if (current.state !== "ok" || retired.state !== "ok") return { state: "failed" };
  const byId = new Map(
    [...current.data.devices, ...retired.data.devices].map((d) => [d.deviceId, d]),
  );
  return {
    state: "ok",
    data: { devices: [...byId.values()], more: current.data.more || retired.data.more },
  };
}

async function readDay({ storeId, date, system }: Ask) {
  const tills = await readTills(storeId);
  const summary = await answer(
    () => consoleGetSalesSummary({ from: date, to: date, store_id: storeId }),
    (s) => ({ store: s.stores[0], asOf: s.asOf }),
  );
  const store = summary.state === "ok" ? summary.data.store : undefined;
  if (summary.state !== "ok" || !store) throw new Error("day-close");

  const day = {
    timeZone: store.storeTimezone,
    current: store.currentBusinessDate,
    asOf: summary.data.asOf,
  };
  const next = dayAfter({ date, timeZone: day.timeZone });
  const cashOf = (on: string) =>
    answer(
      () => consoleGetCashDifferences({ from: on, to: on, store_id: storeId }),
      (c) => ({ row: storeRow(storeId)(c), limits: c.limits }),
    );
  const closesOf = (on: string) =>
    answer(
      () =>
        consoleListShiftCloses({
          store_id: storeId,
          closed_from: zonedDayStartIso({ date: on, timeZone: day.timeZone }),
          closed_to: zonedDayStartIso(dayAfter({ date: on, timeZone: day.timeZone })),
          page_size: PAGE,
        }),
      (page): ClosesRead => ({ items: page.items, more: Boolean(page.nextCursor) }),
    );
  // A shift of this day may be closed after midnight, so the next day is read too.
  const later = next.date <= day.current;
  const [cash, nextCash, closes, nextCloses, quarantine] = await Promise.all([
    cashOf(date),
    later ? cashOf(next.date) : undefined,
    closesOf(date),
    later ? closesOf(next.date) : undefined,
    system
      ? answer(
          () => consoleListQuarantinedSales({ state: "open", store_id: storeId }),
          (page) => page.items.length > 0 || Boolean(page.nextCursor),
        )
      : ({ state: "hidden" } as const),
  ]);
  const sales: Source<SalesKpis | null> = system
    ? { state: "ok", data: store.days.find((d) => d.businessDate === date)?.kpis ?? null }
    : { state: "hidden" };
  const rowOf = (read: typeof cash): Source<StoreCashDifferences | null> =>
    read.state === "ok" ? { state: "ok", data: read.data.row } : { state: "failed" };
  return {
    day,
    reads: {
      tills,
      sales,
      quarantine,
      closes,
      cash: rowOf(cash),
      nextCash: nextCash ? rowOf(nextCash) : undefined,
      nextCloses,
    },
    cashLimit:
      cash.state === "ok"
        ? { amount: cash.data.limits.perShift, currencyCode: cash.data.limits.currencyCode }
        : null,
  };
}

export interface DayCloseReads {
  /** Null until the reads answer, and after they fail as a whole. */
  data: Awaited<ReturnType<typeof readDay>> | null;
  /** The store's day could not be read: no zone, so nothing can be judged. */
  dayFailed: boolean;
  retry: () => void;
}

export function useDayCloseReads(
  scope: InventoryScope,
  storeId: string,
  date: string | null,
): DayCloseReads {
  const system = canSeeSystemDetail(scope.role);
  const result = useQuery({
    queryKey: ["day-close", scope.tenantId, scope.activeStoreId, date, system],
    enabled: Boolean(scope.tenantId) && date !== null,
    queryFn: () => readDay({ storeId, date: date as string, system }),
    retry: false,
  });
  return {
    // A failed re-read leaves no earlier "clean" on screen.
    data: result.error ? null : (result.data ?? null),
    dayFailed: Boolean(result.error),
    retry: () => void result.refetch(),
  };
}
