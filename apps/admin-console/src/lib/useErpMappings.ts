/**
 * RT-725 query and mutation hooks for the ERPNext mapping screens, over the
 * wrappers in `src/lib/erp-mapping-queries.ts`, keyed by the active tenant.
 *
 * Reads are not retried: a refusal is shown as it is. Mutations run only from
 * an explicit, confirmed click, are sent once (never retried, never re-sent on
 * a failure), and carry the version the operator saw. After a success, and
 * after a refusal that means the list on screen may be wrong (409, 404, an
 * unknown outcome), the lists are read again; the mutation is not.
 */
import {
  type ErpnextItemMapping,
  type ErpnextTransitWarehouseMapping,
  type ErpnextWarehouseMapping,
  type ItemMappingState,
  tenantAdminConfirmErpnextItemMapping,
  tenantAdminGetErpnextTransitWarehouseMapping,
  tenantAdminListErpnextItemMappings,
  tenantAdminListErpnextWarehouseMappings,
  tenantAdminRetireErpnextItemMapping,
  tenantAdminRetireErpnextTransitWarehouseMapping,
  tenantAdminRetireErpnextWarehouseMapping,
  tenantAdminSetErpnextTransitWarehouseMapping,
  tenantAdminSetErpnextWarehouseMapping,
  tenantAdminSuggestErpnextItemMapping,
} from "@/lib/erp-mapping-queries";
import type { MappingResult } from "@/lib/mapping-result";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type MappingFailure,
  type MappingOp,
  classifyFailure,
  shouldRefreshAfter,
} from "./erpMappingLogic";

export const mappingQueryKeys = {
  all: (tenantId: string | null) => ["erp-mappings", tenantId] as const,
  items: (tenantId: string | null, state: ItemMappingState | "") =>
    ["erp-mappings", tenantId, "items", state] as const,
  warehouses: (tenantId: string | null) => ["erp-mappings", tenantId, "warehouses"] as const,
  transit: (tenantId: string | null) => ["erp-mappings", tenantId, "transit"] as const,
};

class MappingFetchError extends Error {
  constructor(readonly failure: MappingFailure) {
    super("erp-mappings");
  }
}

/**
 * One call: the payload, or the typed failure. No answer at all classifies per
 * `op` (a failed read, an unknown mutation outcome). Never retried.
 */
async function callOnce<P>(
  op: MappingOp,
  call: () => Promise<MappingResult<P>>,
): Promise<MutationOutcome<P>> {
  let res: MappingResult<P>;
  try {
    res = await call();
  } catch {
    return { ok: false, failure: classifyFailure(op, undefined) };
  }
  if (res.status >= 400 || res.data === undefined) {
    return { ok: false, failure: classifyFailure(op, res) };
  }
  return { ok: true, data: res.data };
}

/** One read's payload; its failure is thrown for the query to hold. */
async function read<P>(op: MappingOp, call: () => Promise<MappingResult<P>>): Promise<P> {
  const outcome = await callOnce(op, call);
  if (!outcome.ok) throw new MappingFetchError(outcome.failure);
  return outcome.data;
}

export interface ListView<T> {
  rows: T[];
  isLoading: boolean;
  /** Another page exists after the rows shown (the last page's `nextCursor`). */
  hasMore: boolean;
  /** The next page is being read. */
  loadingMore: boolean;
  /** Reading the next page failed; the rows already shown are proven and stay. */
  moreFailure?: MappingFailure;
  /** Reads the next page. Ignored while one is in flight. */
  loadMore: () => void;
  /** Drops every loaded page and reads from the first again (a rejected cursor cannot be cured otherwise). */
  reload: () => void;
  /** A failure with nothing loaded. */
  failure?: MappingFailure;
  /** A re-read failed while earlier rows stay on screen. */
  staleFailure?: MappingFailure;
  asOf?: number;
  retry: () => void;
}

function failureOf(error: unknown): MappingFailure | undefined {
  if (!error) return undefined;
  return error instanceof MappingFetchError ? error.failure : { kind: "failed" };
}

function listView<T>(
  result: {
    data?: { items: T[] };
    error: unknown;
    isLoading: boolean;
    dataUpdatedAt: number;
    refetch: () => Promise<unknown>;
  },
  enabled: boolean,
): ListView<T> {
  const failure = failureOf(result.error);
  const hasData = result.data !== undefined;
  return {
    rows: result.data?.items ?? [],
    isLoading: enabled && result.isLoading,
    hasMore: false,
    loadingMore: false,
    loadMore: () => undefined,
    reload: () => void result.refetch(),
    failure: hasData ? undefined : failure,
    staleFailure: hasData ? failure : undefined,
    asOf: hasData ? result.dataUpdatedAt : undefined,
    retry: () => void result.refetch(),
  };
}

/** Rows asked for per page of the item list (the contract allows 1 to 500). */
const ITEM_PAGE_SIZE = 100;

/** One page of a keyset list. A missing or null `nextCursor` is the last page. */
interface KeysetPage<T> {
  items: T[];
  nextCursor?: string | null;
}

/** The rows of every loaded page, each id once: a keyset page never repeats a row. */
function rowsOnce<T>(pages: KeysetPage<T>[] | undefined, idOf: (row: T) => string): T[] {
  const rows = new Map<string, T>();
  for (const page of pages ?? []) {
    for (const row of page.items) if (!rows.has(idOf(row))) rows.set(idOf(row), row);
  }
  return [...rows.values()];
}

/** A keyset list read page by page: the item mappings, and the item setup products (RTV-147). */
export function useKeysetList<T>(list: {
  op: MappingOp;
  queryKey: readonly unknown[];
  enabled: boolean;
  load: (cursor: string | undefined) => Promise<MappingResult<KeysetPage<T>>>;
  idOf: (row: T) => string;
}): ListView<T> {
  const { op, queryKey, enabled, load, idOf } = list;
  const qc = useQueryClient();
  const query = useInfiniteQuery({
    queryKey,
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => read(op, () => load(pageParam)),
    // A missing or null `nextCursor` (the last page, or a server that does not page) ends the list.
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
  const failure = failureOf(query.error);
  // A retry of the failed page is in flight: show the busy button again, not the old failure.
  const continuationFailed = query.isFetchNextPageError && !query.isFetchingNextPage;
  const hasData = query.data !== undefined;
  return {
    rows: rowsOnce(query.data?.pages, idOf),
    isLoading: enabled && query.isLoading,
    hasMore: Boolean(query.hasNextPage),
    loadingMore: query.isFetchingNextPage,
    moreFailure: continuationFailed ? failure : undefined,
    loadMore: () => {
      if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
    },
    reload: () => void qc.resetQueries({ queryKey, exact: true }),
    failure: hasData ? undefined : failure,
    staleFailure: hasData && !continuationFailed ? failure : undefined,
    asOf: hasData ? query.dataUpdatedAt : undefined,
    retry: () => void query.refetch(),
  };
}

export function useItemMappings(
  tenantId: string | null,
  state: ItemMappingState | "",
  enabled: boolean,
): ListView<ErpnextItemMapping> {
  return useKeysetList({
    op: "listItems",
    queryKey: mappingQueryKeys.items(tenantId, state),
    enabled: enabled && Boolean(tenantId),
    load: (cursor) =>
      tenantAdminListErpnextItemMappings(state === "" ? undefined : state, {
        cursor,
        limit: ITEM_PAGE_SIZE,
      }),
    idOf: (row) => row.id,
  });
}

export function useWarehouseMappings(
  tenantId: string | null,
  enabled: boolean,
): ListView<ErpnextWarehouseMapping> {
  const active = enabled && Boolean(tenantId);
  const result = useQuery({
    queryKey: mappingQueryKeys.warehouses(tenantId),
    enabled: active,
    queryFn: () => read("listWarehouses", tenantAdminListErpnextWarehouseMappings),
    retry: false,
  });
  return listView(result, active);
}

// --- Mutations ---------------------------------------------------------------------------

export type MutationOutcome<P> = { ok: true; data: P } | { ok: false; failure: MappingFailure };

export interface MappingMutation<V, P> {
  /** Sends the change once. Ignored while one is already in flight. */
  run: (vars: V, onDone?: (outcome: MutationOutcome<P>) => void) => void;
  pending: boolean;
  failure?: MappingFailure;
  reset: () => void;
}

export function useMappingMutation<V, P>(
  tenantId: string | null,
  op: MappingOp,
  call: (vars: V) => Promise<MappingResult<P>>,
): MappingMutation<V, P> {
  const qc = useQueryClient();
  const mutation = useMutation({
    retry: false,
    mutationFn: (vars: V) => callOnce(op, () => call(vars)),
    onSuccess: (outcome) => {
      if (outcome.ok || shouldRefreshAfter(outcome.failure)) {
        void qc.invalidateQueries({ queryKey: mappingQueryKeys.all(tenantId) });
        // A transit change moves the shipment-transfers readiness (RT-1648): read it again.
        if (op === "setTransit" || op === "retireTransit") {
          void qc.invalidateQueries({ queryKey: ["inventory"] });
        }
      }
    },
  });
  const outcome = mutation.data;
  return {
    run: (vars, onDone) => {
      if (mutation.isPending) return;
      mutation.mutate(vars, { onSuccess: (result) => onDone?.(result) });
    },
    pending: mutation.isPending,
    failure: outcome && !outcome.ok ? outcome.failure : undefined,
    reset: mutation.reset,
  };
}

export interface VersionedTarget {
  id: string;
  version: number;
}

export function useConfirmItemMapping(tenantId: string | null) {
  return useMappingMutation(tenantId, "confirm", (target: VersionedTarget) =>
    tenantAdminConfirmErpnextItemMapping(target.id, target.version),
  );
}

export function useRetireItemMapping(tenantId: string | null) {
  return useMappingMutation(tenantId, "retireItem", (target: VersionedTarget) =>
    tenantAdminRetireErpnextItemMapping(target.id, target.version),
  );
}

export function useSuggestItemMapping(tenantId: string | null) {
  return useMappingMutation(
    tenantId,
    "suggest",
    (body: { tenant_product_id: string; erpnext_item_ref: string }) =>
      tenantAdminSuggestErpnextItemMapping(body),
  );
}

export function useSetWarehouseMapping(tenantId: string | null) {
  return useMappingMutation(
    tenantId,
    "setWarehouse",
    (body: { store_id: string; erpnext_warehouse_ref: string }) =>
      tenantAdminSetErpnextWarehouseMapping(body),
  );
}

export function useRetireWarehouseMapping(tenantId: string | null) {
  return useMappingMutation(tenantId, "retireWarehouse", (target: VersionedTarget) =>
    tenantAdminRetireErpnextWarehouseMapping(target.id, target.version),
  );
}

// --- Transit warehouse (RT-1574, RT-1648) ------------------------------------------------

/** One record read whole: the transit mapping, and the item setup setting (RTV-147). */
export interface RecordView<P> {
  /** Undefined until read. */
  data: P | undefined;
  isLoading: boolean;
  /** A failure with nothing loaded. */
  failure?: MappingFailure;
  /** A re-read failed while the earlier answer stays on screen. */
  staleFailure?: MappingFailure;
  asOf?: number;
  retry: () => void;
}

export function useMappingRecord<P>(
  op: MappingOp,
  queryKey: readonly unknown[],
  enabled: boolean,
  load: () => Promise<MappingResult<P>>,
): RecordView<P> {
  const result = useQuery({ queryKey, enabled, queryFn: () => read(op, load), retry: false });
  const failure = failureOf(result.error);
  const hasData = result.data !== undefined;
  return {
    data: result.data,
    isLoading: enabled && result.isLoading,
    failure: hasData ? undefined : failure,
    staleFailure: hasData ? failure : undefined,
    asOf: hasData ? result.dataUpdatedAt : undefined,
    retry: () => void result.refetch(),
  };
}

export interface TransitView extends Omit<RecordView<unknown>, "data"> {
  /** The active transit mapping; null when the tenant has none; undefined until read. */
  mapping: ErpnextTransitWarehouseMapping | null | undefined;
}

export function useTransitWarehouseMapping(tenantId: string | null): TransitView {
  const { data, ...view } = useMappingRecord(
    "readTransit",
    mappingQueryKeys.transit(tenantId),
    Boolean(tenantId),
    tenantAdminGetErpnextTransitWarehouseMapping,
  );
  return { ...view, mapping: data?.mapping };
}

export function useSetTransitWarehouseMapping(tenantId: string | null) {
  return useMappingMutation(tenantId, "setTransit", (ref: string) =>
    tenantAdminSetErpnextTransitWarehouseMapping(ref),
  );
}

export function useRetireTransitWarehouseMapping(tenantId: string | null) {
  return useMappingMutation(tenantId, "retireTransit", (target: VersionedTarget) =>
    tenantAdminRetireErpnextTransitWarehouseMapping(target.id, target.version),
  );
}
