import { type KeyedAttempt, reuseOrNewKey } from "@/lib/idempotency-key";
import {
  type BulkDismissOutcome,
  type CreateProductFromUnknownItemRequest,
  type ListUnknownItemsParams,
  type ReviewQueueItem,
  type UnknownItemErrorRender,
  bulkDismissUnknownItems,
  createProductFromUnknownItem,
  dismissUnknownItem,
  inspectUnknownItem,
  linkUnknownItem,
  listUnknownItems,
  mapUnknownItemError,
  reopenUnknownItem,
  unknownItemsQueryKeys,
} from "@/lib/unknown-items-queries";
/**
 * RF-4a query/mutation hooks (T004). Thin TanStack Query bindings over the
 * wrappers in `src/lib/unknown-items-queries.ts`, reusing RF-1's query client.
 * Each surface (list / inspect / dismiss) consumes one of these so the data
 * wiring lives in one place and the components stay presentational.
 *
 * The query RESULT carries the typed-error render decision (mapUnknownItemError)
 * when a call fails, so components branch on data, not on thrown errors —
 * mirroring RF-2's `useTenantQueries` pattern.
 *
 * RT-724 adds the RF-4b writes (create product, reopen, bulk dismiss). Like
 * dismiss, none is retried automatically (the query client sets
 * `mutations.retry: false`); the operator decides whether to try again.
 */
import {
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { keepsKey } from "./unknownItemIdempotency";

export type UnknownItemListResult =
  | { kind: "page"; items: ReviewQueueItem[]; nextCursor: string | null }
  | { kind: "error"; render: UnknownItemErrorRender };

export type UnknownItemInspectResult =
  | { kind: "item"; item: ReviewQueueItem }
  | { kind: "error"; render: UnknownItemErrorRender };

/** SF-4a-1 — the backend-scoped review queue. No client-side authz filter. */
export function useUnknownItemList(activeTenantId: string | null, params: ListUnknownItemsParams) {
  const query = useQuery<UnknownItemListResult>({
    queryKey: unknownItemsQueryKeys.list(activeTenantId, params),
    queryFn: async () => {
      const res = await listUnknownItems(params);
      if (res.status >= 400) {
        return { kind: "error", render: mapUnknownItemError({ ...res, op: "list" }) };
      }
      const data = res.data as
        | { items?: ReviewQueueItem[]; next_cursor?: string | null }
        | undefined;
      return { kind: "page", items: data?.items ?? [], nextCursor: data?.next_cursor ?? null };
    },
  });
  return { result: query.data, isLoading: query.isLoading, refetch: () => void query.refetch() };
}

/**
 * RT-1742 the page size the VNext queue asks for: the contract's maximum. Backend-Core does not walk
 * the cursor yet (`next_cursor` is always null, unknown-items.service.ts), so a full page means
 * "there may be more" and the view says so instead of "end of list".
 */
const UNKNOWN_ITEMS_PAGE_SIZE = 200;

/** One failed page of the walk: the mapped render, so the screen branches on data. */
class UnknownItemPageError extends Error {
  constructor(readonly render: UnknownItemErrorRender) {
    super("unknown-items-page");
  }
}

export interface UnknownItemPagesState {
  /** Every loaded row, in the server's order; a row seen twice (the queue moved) is shown once. */
  rows: ReviewQueueItem[];
  isLoading: boolean;
  /** The first page failed: nothing to show. */
  error?: UnknownItemErrorRender;
  /** A later page, or a refresh of the loaded pages, failed: the loaded rows stay. */
  nextError?: UnknownItemErrorRender;
  hasMore: boolean;
  /** The last page came back full with no cursor: more rows may match than are shown. */
  capped: boolean;
  isFetchingNextPage: boolean;
  loadMore: () => void;
  retry: () => void;
}

const renderOf = (error: unknown): UnknownItemErrorRender =>
  error instanceof UnknownItemPageError
    ? error.render
    : { kind: "generic", messageKey: "errors.generic" };

/**
 * RT-1742 the queue as a keyset walk (`next_cursor`), for the VNext Unmatched view: Load more reads
 * the next page; nothing reads on a timer and nothing is retried on its own. Keyed under the same
 * tenant prefix as the classic list, so every write's invalidation reaches it.
 */
export function useUnknownItemPages(
  activeTenantId: string | null,
  params: ListUnknownItemsParams,
): UnknownItemPagesState {
  const query = useInfiniteQuery({
    queryKey: [...unknownItemsQueryKeys.list(activeTenantId, params), "walk"],
    enabled: activeTenantId !== null,
    initialPageParam: undefined as string | undefined,
    retry: false,
    queryFn: async ({ pageParam }) => {
      const res = await listUnknownItems({
        ...params,
        limit: UNKNOWN_ITEMS_PAGE_SIZE,
        ...(pageParam ? { cursor: pageParam } : {}),
      });
      if (res.status >= 400) {
        throw new UnknownItemPageError(mapUnknownItemError({ ...res, op: "list" }));
      }
      return { items: res.data?.items ?? [], nextCursor: res.data?.next_cursor ?? null };
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const pages = query.data?.pages ?? [];
  const byId = new Map<string, ReviewQueueItem>();
  for (const r of pages.flatMap((p) => p.items)) if (!byId.has(r.id)) byId.set(r.id, r);
  const rows = [...byId.values()];
  const firstFailed = query.isError && pages.length === 0;
  return {
    rows,
    isLoading: query.isLoading || (firstFailed && query.isFetching),
    error: firstFailed && !query.isFetching ? renderOf(query.error) : undefined,
    nextError:
      query.isFetchNextPageError || query.isRefetchError ? renderOf(query.error) : undefined,
    hasMore: query.hasNextPage,
    capped: !query.hasNextPage && (pages.at(-1)?.items.length ?? 0) >= UNKNOWN_ITEMS_PAGE_SIZE,
    isFetchingNextPage: query.isFetchingNextPage,
    loadMore: () => void query.fetchNextPage(),
    retry: () =>
      void (pages.length === 0 || query.isRefetchError ? query.refetch() : query.fetchNextPage()),
  };
}

/** SF-4a-2 — inspect one item. 404 renders uniformly (SI-004). */
export function useUnknownItemInspect(id: string | undefined) {
  const query = useQuery<UnknownItemInspectResult>({
    queryKey: id ? unknownItemsQueryKeys.item(id) : ["rf4a", "unknown-item", "none"],
    enabled: Boolean(id),
    queryFn: async () => {
      const res = await inspectUnknownItem(id as string);
      if (res.status >= 400) {
        return { kind: "error", render: mapUnknownItemError({ ...res, op: "inspect" }) };
      }
      return { kind: "item", item: res.data as ReviewQueueItem };
    },
  });
  return {
    result: query.data,
    isLoading: query.isLoading,
    /** The read itself failed (network): nothing was answered. */
    failed: query.isError,
    retry: () => void query.refetch(),
  };
}

/**
 * SF-4a-3 — dismiss behind a confirm. Invalidates the queue on success so the
 * terminal row drops from the pending page (S8 parity). The mutation result
 * carries the mapped error (including the dismiss-only 409 already_reconciled)
 * so the surface can render it inline.
 */
export function useUnknownItemDismiss(activeTenantId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const res = await dismissUnknownItem(id);
      if (res.status >= 400) {
        return {
          ok: false as const,
          render: mapUnknownItemError({ ...res, op: "dismiss" }),
        };
      }
      return { ok: true as const, item: res.data as ReviewQueueItem };
    },
    onSuccess: (result) => refreshAfter(qc, activeTenantId, result),
  });
}

/** A write's result: the returned row (or outcomes), or the mapped error. */
export type UnknownItemWriteResult<T> =
  | { ok: true; value: T }
  | { ok: false; render: UnknownItemErrorRender };

/**
 * After a write that answered: a success, or a 409 `already_reconciled` (the item was settled
 * elsewhere meanwhile, RT-1742), reads the queue, the item and the Today count again. Any other
 * refusal changed nothing, so nothing is read.
 */
function refreshAfter(
  qc: QueryClient,
  activeTenantId: string | null,
  result:
    | { ok: true; item?: ReviewQueueItem; value?: ReviewQueueItem }
    | { ok: false; render: UnknownItemErrorRender },
): void {
  // The answer carries the item as it is now: show it at once (an open inspector stops offering
  // pending actions), then read everything again.
  const now = result.ok ? (result.item ?? result.value) : undefined;
  if (now?.id) qc.setQueryData(unknownItemsQueryKeys.item(now.id), { kind: "item", item: now });
  if (result.ok || result.render.kind === "already-reconciled") {
    invalidateAfterWrite(qc, activeTenantId);
  }
}

/**
 * The Today panel's "barcodes sold but not in the catalog" count (`overviewKey("today-unknown")` in
 * attention, which lib may not import): matched by its two leading key parts.
 */
const isTodayUnknownCount = (key: readonly unknown[]): boolean =>
  key[0] === "overview" && key[1] === "today-unknown";

/**
 * After a write: refresh the tenant's queue (every variant), the item views and, since RT-1742, the
 * Today count. Run from the hooks' own `onSuccess`, so it happens even if the screen that started
 * the write has gone (the operator navigated away while it was in flight).
 */
function invalidateAfterWrite(qc: QueryClient, activeTenantId: string | null): void {
  void qc.invalidateQueries({ queryKey: ["rf4a", "unknown-items", activeTenantId] });
  void qc.invalidateQueries({ queryKey: ["rf4a", "unknown-item"] });
  void qc.invalidateQueries({ predicate: (q) => isTodayUnknownCount(q.queryKey) });
}

/**
 * RT-724 — create a tenant product from a pending item. 201 returns the item,
 * now `resolved` / `created`. The form owns its input, so a refusal (400, 409
 * `alias_conflict`) leaves what the operator typed in place.
 */
export function useUnknownItemCreateProduct(activeTenantId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      id: string;
      body: CreateProductFromUnknownItemRequest;
    }): Promise<UnknownItemWriteResult<ReviewQueueItem>> => {
      const res = await createProductFromUnknownItem(input.id, input.body);
      if (res.status >= 400) {
        return { ok: false, render: mapUnknownItemError({ ...res, op: "createProduct" }) };
      }
      return { ok: true, value: res.data as ReviewQueueItem };
    },
    onSuccess: (result) => {
      if (result.ok) invalidateAfterWrite(qc, activeTenantId);
    },
  });
}

/**
 * RT-767 — link a pending item to a product chosen in the picker. 200 returns the
 * item, now `resolved` / `linked`. Not keyed (the contract documents no key). A
 * refusal changes nothing, except `already_reconciled`: the item was resolved
 * meanwhile, so the queue and the item are read again.
 */
export function useUnknownItemLink(activeTenantId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      id: string;
      productId: string;
    }): Promise<UnknownItemWriteResult<ReviewQueueItem>> => {
      const res = await linkUnknownItem(input.id, input.productId);
      if (res.status >= 400) {
        return { ok: false, render: mapUnknownItemError({ ...res, op: "link" }) };
      }
      return { ok: true, value: res.data as ReviewQueueItem };
    },
    onSuccess: (result) => refreshAfter(qc, activeTenantId, result),
  });
}

/**
 * Keyed attempts per query client, by slot (`reopen:<id>`, `bulk-dismiss`): kept outside the
 * component, so a manual retry after an uncertain answer (5xx, 425) reuses the key even when the
 * screen that started it was closed and opened again (RT-1742). They live as long as the query
 * client; the server scopes keys by user and tenant, so a key left after sign-out is never replayed
 * for someone else.
 */
const attemptsByClient = new WeakMap<QueryClient, Map<string, KeyedAttempt>>();

/**
 * Hold one keyed attempt across manual retries: reuse the key for the same
 * fingerprint while the last outcome was unsettled, drop it on a final one.
 */
function keyedAttempts(qc: QueryClient) {
  let attempts = attemptsByClient.get(qc);
  if (!attempts) {
    attempts = new Map();
    attemptsByClient.set(qc, attempts);
  }
  const held = attempts;
  return {
    keyFor(slot: string, fingerprint: string): string {
      const next = reuseOrNewKey(held.get(slot), fingerprint);
      held.set(slot, next);
      return next.key;
    },
    /** Drops the slot on a final answer, unless a newer attempt (another body) holds it now. */
    settle(slot: string, key: string, render?: UnknownItemErrorRender): void {
      if (render && keepsKey(render)) return;
      if (held.get(slot)?.key === key) held.delete(slot);
    },
  };
}

/**
 * RT-724 — reopen a dismissed item (tenant-wide actors only; a store-scoped
 * actor gets 403 `forbidden`). 201 returns the fresh `pending` row.
 */
export function useUnknownItemReopen(activeTenantId: string | null) {
  const qc = useQueryClient();
  const attempt = keyedAttempts(qc);
  return useMutation({
    mutationFn: async (id: string): Promise<UnknownItemWriteResult<ReviewQueueItem>> => {
      const slot = `reopen:${id}`;
      const key = attempt.keyFor(slot, slot);
      const res = await reopenUnknownItem(id, key);
      if (res.status >= 400) {
        const render = mapUnknownItemError({ ...res, op: "reopen" });
        attempt.settle(slot, key, render);
        return { ok: false, render };
      }
      attempt.settle(slot, key);
      return { ok: true, value: res.data as ReviewQueueItem };
    },
    onSuccess: (result) => refreshAfter(qc, activeTenantId, result),
  });
}

/**
 * RT-724 — dismiss a selection (≤ BULK_DISMISS_MAX ids; more is rejected whole
 * with a 400). 200 carries one outcome per id; a mixed batch still succeeds.
 */
export function useUnknownItemBulkDismiss(activeTenantId: string | null) {
  const qc = useQueryClient();
  const attempt = keyedAttempts(qc);
  const slot = `bulk-dismiss:${activeTenantId}`;
  return useMutation({
    mutationFn: async (ids: string[]): Promise<UnknownItemWriteResult<BulkDismissOutcome[]>> => {
      // One normalized body serves both the key fingerprint and the request, so
      // a retry of the same selection replays the exact body its key was minted for.
      const sorted = [...ids].sort((a, b) => a.localeCompare(b));
      const key = attempt.keyFor(slot, JSON.stringify(sorted));
      const res = await bulkDismissUnknownItems(sorted, key);
      if (res.status >= 400) {
        const render = mapUnknownItemError({ ...res, op: "bulkDismiss" });
        attempt.settle(slot, key, render);
        return { ok: false, render };
      }
      attempt.settle(slot, key);
      const data = res.data as { outcomes?: BulkDismissOutcome[] } | undefined;
      return { ok: true, value: data?.outcomes ?? [] };
    },
    onSuccess: (result) => {
      if (result.ok) invalidateAfterWrite(qc, activeTenantId);
    },
  });
}
