/**
 * RTV-30 the write-off requests' reads and keyed writes.
 *
 * A write holds its `Idempotency-Key` and its body outside the sheet, per query client and slot
 * (tenant, person or request, action), until the server says what happened: a lost answer, a 425,
 * a 429 or a 5xx keeps both, so sending again replays instead of writing twice. A held body is
 * resent as first built.
 */
import { requestIdStringOf } from "@/lib/backend-envelope";
import { type KeyedAttempt, reuseOrNewKey } from "@/lib/idempotency-key";
import {
  type CreateWriteOffRequestCommand,
  type WriteOffListQuery,
  type WriteOffRef,
  type WriteOffRequest,
  type WriteOffRequestList,
  approveWriteOffRequest,
  cancelWriteOffRequest,
  createWriteOffRequest,
  getWriteOffRequest,
  listWriteOffRequests,
  rejectWriteOffRequest,
} from "@/lib/write-off-queries";
import { errorCodeOf } from "@/lib/write-outcome";
import { WRITE_TIMEOUT_MS, withTimeout } from "@/lib/writeTimeout";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, useSyncExternalStore } from "react";
import {
  type InventoryScope,
  type PagedState,
  type ReadState,
  useInventoryPages,
  useInventoryRead,
} from "./inventoryRead";
import { REORDER_KEY } from "./useReorderSuggestions";

export const WRITE_OFFS_KEY = "write-offs";

/** The numbers beside a page: every waiting request of the caller's stores, whatever the filter. */
export type WriteOffCounts = Omit<WriteOffRequestList, "items" | "nextCursor">;

export function useWriteOffList(
  scope: InventoryScope,
  query: Pick<WriteOffListQuery, "state" | "canApprove">,
): PagedState<WriteOffRequest> & { counts?: WriteOffCounts } {
  const storeId = scope.activeStoreId ?? undefined;
  // The counts of the newest first page; a filter change keeps none from before.
  const [counts, setCounts] = useState<{ of: string; value: WriteOffCounts }>();
  const of = JSON.stringify([scope.tenantId, storeId, scope.role, query]);
  const list = useInventoryPages<WriteOffRequest, WriteOffRequestList>({
    queryKey: [
      WRITE_OFFS_KEY,
      "list",
      scope.tenantId,
      scope.activeStoreId,
      scope.role,
      query.state,
      Boolean(query.canApprove),
    ],
    scope,
    fetchPage: async (page) => {
      const res = await listWriteOffRequests({
        ...query,
        ...(storeId ? { storeId } : {}),
        ...page,
      });
      if (res.status < 400 && res.data && !page.cursor) {
        const { items: _, nextCursor: __, ...value } = res.data;
        setCounts({ of, value });
      }
      return res;
    },
  });
  return { ...list, counts: counts?.of === of ? counts.value : undefined };
}

export function useWriteOff(scope: InventoryScope, ref: WriteOffRef): ReadState<WriteOffRequest> {
  return useInventoryRead<WriteOffRequest>({
    queryKey: [WRITE_OFFS_KEY, "one", scope.tenantId, ref.storeId, ref.requestId],
    scope,
    load: () => getWriteOffRequest(ref),
  });
}

/** After anything changed stock or a request: what shows it is read again. */
function invalidateAfterWrite(qc: QueryClient): void {
  for (const key of [WRITE_OFFS_KEY, "inventory", "overview", "stock-discrepancies", REORDER_KEY]) {
    void qc.invalidateQueries({ queryKey: [key] });
  }
}

// --- Keyed writes -------------------------------------------------------------------

export type WriteOffAnswer =
  | { kind: "done"; request: WriteOffRequest }
  /** Whether it was saved is not known; the key and the body are kept. */
  | { kind: "notKnown" }
  /** Not looked at yet (425, 429): the same request can be sent again after the wait. */
  | { kind: "wait"; retryAfter?: number }
  | { kind: "refused"; status: number; code?: string; lineNo?: number; requestId?: string };

interface Held<B> {
  attempt: KeyedAttempt;
  body: B;
  /** The server may have the request: nothing but the same body may be sent under this slot. */
  unknown: boolean;
}

interface Store {
  held: Map<string, Held<unknown>>;
  listeners: Set<() => void>;
}

const stores = new WeakMap<QueryClient, Store>();

function storeOf(qc: QueryClient): Store {
  let store = stores.get(qc);
  if (!store) {
    store = { held: new Map(), listeners: new Set() };
    stores.set(qc, store);
  }
  return store;
}

function hold<B>(store: Store, slot: string, held: Held<B> | null): void {
  if (held) store.held.set(slot, held);
  else store.held.delete(slot);
  for (const listen of store.listeners) listen();
}

type Raw = Awaited<ReturnType<typeof getWriteOffRequest>>;
type Send<B> = (body: B, key: string, signal: AbortSignal) => Promise<Raw>;

function lineNoOf(error: unknown): number | undefined {
  const details = (error as { error?: { details?: { lineNo?: unknown } } } | undefined)?.error
    ?.details;
  return typeof details?.lineNo === "number" ? details.lineNo : undefined;
}

/**
 * A 401, 403, 404 or key conflict on a resend says nothing about the first try; on a first try
 * they are refusals. Any other 4xx says the command was not applied.
 */
function answerOf(res: Raw, resend: boolean): WriteOffAnswer {
  if (res.status < 300 && res.data?.id) return { kind: "done", request: res.data };
  if (res.status === 425 || res.status === 429) {
    return { kind: "wait", retryAfter: res.retryAfter };
  }
  if (res.status < 400 || res.status >= 500) return { kind: "notKnown" };
  const code = errorCodeOf(res.error);
  const silent = [401, 403, 404].includes(res.status) || code === "idempotency_key_conflict";
  if (code === "idempotency_key_conflict" || (resend && silent)) return { kind: "notKnown" };
  return {
    kind: "refused",
    status: res.status,
    code,
    lineNo: lineNoOf(res.error),
    requestId: requestIdStringOf(res.error),
  };
}

export interface KeyedWrite<B> {
  pending: boolean;
  answer: WriteOffAnswer | null;
  /** The held body of a request whose outcome is not known. */
  unknown: B | undefined;
  /** `body` is built only for a new request: a held one is resent as it is. */
  submit: (body: () => B) => Promise<WriteOffAnswer | undefined>;
  /** An edit: a refusal no longer describes the form. */
  clear: () => void;
  /** Drop a request whose outcome is not known (the person checked the list first). */
  discard: () => void;
}

/**
 * One keyed command per slot. `freeze` (a new request): while the outcome is not known, the held
 * body is what gets sent, whatever the form says. Otherwise a different body takes a new key: the
 * state guard already stops a second decision.
 */
function useKeyedWrite<B>(slot: string, send: Send<B>, freeze = false): KeyedWrite<B> {
  const qc = useQueryClient();
  const store = storeOf(qc);
  const held = useSyncExternalStore(
    (listen) => {
      store.listeners.add(listen);
      return () => store.listeners.delete(listen);
    },
    () => store.held.get(slot) as Held<B> | undefined,
  );
  const [pending, setPending] = useState(false);
  const [answer, setAnswer] = useState<WriteOffAnswer | null>(null);
  // A second click lands before `pending` re-renders: only one request leaves.
  const sending = useRef(false);

  async function once(build: () => B): Promise<WriteOffAnswer> {
    const before = store.held.get(slot) as Held<B> | undefined;
    const body = freeze && before?.unknown ? before.body : build();
    const attempt = reuseOrNewKey(before?.attempt, JSON.stringify(body));
    const resend = Boolean(before?.unknown) && attempt.key === before?.attempt.key;
    // Held as unknown before it leaves: closing or reloading the sheet must not lose it.
    hold(store, slot, { attempt, body, unknown: true });
    let res: Raw;
    try {
      res = await withTimeout((signal) => send(body, attempt.key, signal), WRITE_TIMEOUT_MS);
    } catch {
      return { kind: "notKnown" };
    }
    const found = answerOf(res, resend);
    if (found.kind === "done" || found.kind === "refused") hold(store, slot, null);
    // A 429 was not looked at; a 425 means this key is already being worked on.
    if (found.kind === "wait") {
      hold(store, slot, { attempt, body, unknown: resend || res.status === 425 });
    }
    return found;
  }

  async function submit(build: () => B): Promise<WriteOffAnswer | undefined> {
    if (sending.current) return undefined;
    sending.current = true;
    setPending(true);
    setAnswer(null);
    try {
      const found = await once(build);
      setAnswer(found);
      if (found.kind === "done") invalidateAfterWrite(qc);
      // A refusal often means the request changed under the person: read it again.
      if (found.kind === "refused") {
        void qc.invalidateQueries({ queryKey: [WRITE_OFFS_KEY] });
      }
      return found;
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  return {
    pending,
    answer,
    unknown: held?.unknown ? held.body : undefined,
    submit,
    clear: () => setAnswer(null),
    discard: () => {
      hold(store, slot, null);
      setAnswer(null);
    },
  };
}

/** A new request, held for this person in this tenant until its outcome is known. */
export interface CreateBody<D> {
  storeId: string;
  command: CreateWriteOffRequestCommand;
  /** What the form showed when it was sent, so the frozen form can show it again. */
  draft: D;
}

export function useCreateWriteOff<D>(
  tenantId: string | null,
  userId: string,
): KeyedWrite<CreateBody<D>> {
  return useKeyedWrite<CreateBody<D>>(
    `${tenantId}:${userId}:create`,
    (b, key, signal) => createWriteOffRequest(b.storeId, b.command, key, signal),
    true,
  );
}

export function useWriteOffDecisions(tenantId: string | null, ref: WriteOffRef) {
  const slot = `${tenantId}:${ref.requestId}`;
  return {
    approve: useKeyedWrite<string[]>(`${slot}:approve`, (ids, key, signal) =>
      approveWriteOffRequest(ref, ids, key, signal),
    ),
    reject: useKeyedWrite<string>(`${slot}:reject`, (reason, key, signal) =>
      rejectWriteOffRequest(ref, reason, key, signal),
    ),
    cancel: useKeyedWrite<{ reason: string | null }>(`${slot}:cancel`, (b, key, signal) =>
      cancelWriteOffRequest(ref, b.reason, key, signal),
    ),
  };
}
