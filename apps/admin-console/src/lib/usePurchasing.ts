/**
 * RT-1693 purchasing reads and writes (RT-1759: moved to `lib` so VNext Stock shares them; the
 * caller's scope hook stays in `purchasing`) (react-query). Keys carry the active tenant (and the store for
 * store-scoped lists), so a scope switch re-queries and never shows another tenant's documents. Reads
 * are not retried: the operator decides. Every list pages by the server's opaque `nextPageToken`; a
 * failed "show more" keeps the rows already shown (UX-10.18).
 *
 * A write goes through `usePurchasingWrite`: one Idempotency-Key per intended action, kept while the
 * same body is retried after an unclear answer (425, 429, 5xx, a lost response), so the server
 * replays instead of recording a second receipt, invoice or payment.
 */
import { type MessageKey, useT } from "@/i18n";
import { type QueryClient, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { errorCodeOf, requestIdOf } from "./backend-envelope";
import type { PurchasingPage } from "./purchasing-queries";
import { type WriteOutcome, classifyWrite } from "./purchasingLogic";
import { KeyedAttempt } from "./write-outcome";

export const purchasingKeys = {
  all: (tenantId: string | null) => ["purchasing", tenantId] as const,
  list: (tenantId: string | null, name: string, ...parts: (string | undefined)[]) =>
    ["purchasing", tenantId, name, ...parts.map((p) => p ?? "")] as const,
};

export interface ReadError {
  kind: "session" | "notAvailable" | "generic";
  requestId?: string;
}

export class ReadFailure extends Error {
  constructor(readonly detail: ReadError) {
    super("purchasing-read");
  }
}

interface ListResult<T> {
  status: number;
  data?: PurchasingPage<T>;
  error?: unknown;
}

export interface PagedList<T> {
  rows: T[];
  hasMore: boolean;
  isLoading: boolean;
  isFetchingNextPage: boolean;
  error?: ReadError;
  loadMore: () => void;
  retry: () => void;
}

export function usePagedList<T>(
  queryKey: readonly unknown[],
  enabled: boolean,
  fetchPage: (pageToken: string | undefined) => Promise<ListResult<T>>,
): PagedList<T> {
  const query = useInfiniteQuery({
    queryKey,
    enabled,
    retry: false,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }: { pageParam: string | undefined }) => {
      const res = await fetchPage(pageParam);
      if (res.status >= 400 || !res.data) {
        const requestId = requestIdOf(res.error);
        if (res.status === 401) throw new ReadFailure({ kind: "session", requestId });
        if (res.status === 404) throw new ReadFailure({ kind: "notAvailable", requestId });
        throw new ReadFailure({ kind: "generic", requestId });
      }
      return res.data;
    },
    getNextPageParam: (last: PurchasingPage<T>) => last.nextPageToken || undefined,
  });
  const rows = (query.data?.pages ?? []).flatMap((p) => p.items);
  const error = query.error
    ? query.error instanceof ReadFailure
      ? query.error.detail
      : { kind: "generic" as const }
    : undefined;
  return {
    rows,
    hasMore: Boolean(query.hasNextPage),
    isLoading: query.isLoading,
    isFetchingNextPage: query.isFetchingNextPage,
    error,
    loadMore: () => void query.fetchNextPage(),
    retry: () => void query.refetch(),
  };
}

interface WriteResult<D> {
  status: number;
  data?: D;
  error?: unknown;
}

export interface WriteState<D> {
  pending: boolean;
  banner?: { variant: "danger" | "warning"; messageKey: MessageKey; requestId?: string };
  /** Sends `body` under this action's key; resolves to the stored document on success. */
  submit: (body: object) => Promise<D | undefined>;
}

/**
 * RT-1759 attempts held per query client by tenant and slot (`<tenant>:receipt:<store>`),
 * outside the component: a store or section switch remounts the screen, and an unclear write must
 * still resend its own key, never a new one. The server scopes keys by user and tenant, so a key
 * left after sign-out is never replayed for someone else.
 */
const attemptsByClient = new WeakMap<QueryClient, Map<string, KeyedAttempt>>();

function heldAttempt(qc: QueryClient, slot: string): KeyedAttempt {
  let held = attemptsByClient.get(qc);
  if (!held) {
    held = new Map();
    attemptsByClient.set(qc, held);
  }
  let attempt = held.get(slot);
  if (!attempt) {
    attempt = new KeyedAttempt();
    held.set(slot, attempt);
  }
  return attempt;
}

export function usePurchasingWrite<D>(
  tenantId: string | null,
  send: (body: never, idempotencyKey: string) => Promise<WriteResult<D>>,
  slot?: string,
): WriteState<D> {
  const queryClient = useQueryClient();
  const own = useRef(new KeyedAttempt());
  const attempt = { current: slot ? heldAttempt(queryClient, `${tenantId}:${slot}`) : own.current };
  const [pending, setPending] = useState(false);
  const [banner, setBanner] = useState<WriteState<D>["banner"]>();

  async function submit(body: object): Promise<D | undefined> {
    if (pending) return undefined;
    setPending(true);
    setBanner(undefined);
    const key = attempt.current.keyFor(JSON.stringify(body));
    let outcome: WriteOutcome;
    let data: D | undefined;
    try {
      const res = await send(body as never, key);
      data = res.data;
      outcome = classifyWrite(res.status, errorCodeOf(res.error), requestIdOf(res.error));
    } catch {
      outcome = { kind: "retryable", messageKey: "purchasing.errors.retry" };
    }
    setPending(false);
    if (outcome.kind === "ok") {
      attempt.current.settle();
      void queryClient.invalidateQueries({ queryKey: purchasingKeys.all(tenantId) });
      return data;
    }
    if (outcome.kind === "refused") attempt.current.settle();
    setBanner({
      variant: outcome.kind === "retryable" ? "warning" : "danger",
      messageKey: outcome.messageKey,
      requestId: outcome.requestId,
    });
    return undefined;
  }

  return { pending, banner, submit };
}

/**
 * A drawer's field errors and per-row errors. `apply` shows what a builder found and returns the
 * body only when there is nothing to show, so a drawer sends nothing the checks refused.
 */
export function useFormErrors<F extends string, L>() {
  const t = useT();
  const [errors, setErrors] = useState<Partial<Record<F, MessageKey>>>({});
  const [rowErrors, setRowErrors] = useState<Record<string, L>>({});
  const err = (f: F): string | undefined => {
    const e = errors[f];
    return e ? t(e) : undefined;
  };
  function apply<B>(
    built: { ok: boolean; body?: B; errors: Partial<Record<F, MessageKey>> },
    rows: Record<string, L>,
  ): B | undefined {
    setErrors(built.errors);
    setRowErrors(rows);
    return built.ok ? built.body : undefined;
  }
  return { errors, rowErrors, err, apply };
}
