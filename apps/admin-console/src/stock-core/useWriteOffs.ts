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
import { type QueryClient, skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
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
  // The counts of the newest first page, cached like the pages so coming back still shows them.
  const qc = useQueryClient();
  const countsKey = [WRITE_OFFS_KEY, "counts", scope.tenantId, storeId, scope.role, query];
  const counts = useQuery<WriteOffCounts>({ queryKey: countsKey, queryFn: skipToken });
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
        qc.setQueryData(countsKey, value);
      }
      return res;
    },
  });
  return { ...list, counts: counts.data };
}

export function useWriteOff(scope: InventoryScope, ref: WriteOffRef): ReadState<WriteOffRequest> {
  return useInventoryRead<WriteOffRequest>({
    queryKey: [WRITE_OFFS_KEY, "one", scope.tenantId, ref.storeId, ref.requestId],
    scope,
    load: () => getWriteOffRequest(ref),
  });
}

function publish(qc: QueryClient, request: WriteOffRequest): void {
  qc.setQueriesData(
    { queryKey: [WRITE_OFFS_KEY, "one"], predicate: (q) => q.queryKey[4] === request.id },
    request,
  );
}

/** After anything changed stock or a request: what shows it is read again. */
export function invalidateAfterWrite(qc: QueryClient): void {
  // An approval can also record a return or close a transfer (RTV-46).
  const documents = ["transfers", "purchasing"];
  const stock = ["inventory", "overview", "stock-discrepancies", REORDER_KEY];
  for (const key of [WRITE_OFFS_KEY, ...documents, ...stock]) {
    void qc.invalidateQueries({ queryKey: [key] });
  }
}

// --- Keyed writes -------------------------------------------------------------------

export type WriteOffAnswer =
  | { kind: "done"; request: WriteOffRequest }
  /** Whether it was saved is not known; the key and the body are kept. */
  /** `tooOld`: the server no longer replays this key, so nothing was sent. */
  | { kind: "notKnown"; signedOut?: boolean; tooOld?: boolean }
  /** Not looked at yet (425, 429): the same request can be sent again after the wait. */
  | { kind: "wait"; retryAfter?: number; busy?: boolean }
  | { kind: "refused"; status: number; code?: string; lineNo?: number; requestId?: string };

interface Held<B> {
  attempt: KeyedAttempt;
  body: B;
  /** The server may have the request: nothing but the same body may be sent under this slot. */
  unknown: boolean;
  /** When this key was first sent. */
  since: number;
}

interface Store {
  held: Map<string, Held<unknown>>;
  listeners: Set<() => void>;
}

const stores = new WeakMap<QueryClient, Store>();

export function storeOf(qc: QueryClient): Store {
  let store = stores.get(qc);
  if (!store) {
    store = { held: new Map(), listeners: new Set() };
    stores.set(qc, store);
  }
  return store;
}

const warnOnUnload = (e: BeforeUnloadEvent): void => e.preventDefault();

function hold<B>(store: Store, slot: string, held: Held<B> | null): void {
  if (held) store.held.set(slot, held);
  else store.held.delete(slot);
  // The held key and body live only in this tab: leaving while an answer is missing asks first.
  const open = [...store.held.values()].some((h) => h.unknown);
  window[open ? "addEventListener" : "removeEventListener"]("beforeunload", warnOnUnload);
  for (const listen of store.listeners) listen();
}

/** The server replays a key's answer for 72 hours; after that a resend would record it again. */
const REPLAY_MS = 70 * 3_600_000;

/** How long the button stays off after a 425: the first try is still being worked on. */
const BUSY_MS = 2_000;

type Raw = Awaited<ReturnType<typeof getWriteOffRequest>>;
type Send<B> = (body: B, key: string, signal: AbortSignal) => Promise<Raw>;

/** The server's clock is behind this device's: the one 400 worth its own words. */
function codeOf(error: unknown): string | undefined {
  const message = (error as { error?: { message?: unknown } } | undefined)?.error?.message;
  if (typeof message === "string" && message.includes("in the future")) return "time_in_future";
  return errorCodeOf(error);
}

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
    // A 425 means an earlier send of this key may still be applied; a 429 was not looked at.
    return { kind: "wait", retryAfter: res.retryAfter, busy: res.status === 425 };
  }
  if (res.status < 400 || res.status >= 500) return { kind: "notKnown" };
  const code = codeOf(res.error);
  const silent = [401, 403, 404].includes(res.status) || code === "idempotency_key_conflict";
  if (code === "idempotency_key_conflict" || (resend && silent)) {
    return { kind: "notKnown", signedOut: res.status === 401 };
  }
  return {
    kind: "refused",
    status: res.status,
    code,
    lineNo: lineNoOf(res.error),
    requestId: requestIdStringOf(res.error),
  };
}

/** One send of the command held under `slot`: the same body takes the same key. */
export async function sendKeyed<B>(
  store: Store,
  slot: string,
  send: Send<B>,
  build: () => B,
  freeze = false,
): Promise<WriteOffAnswer> {
  const before = store.held.get(slot) as Held<B> | undefined;
  // A new request only: a decision sent twice is stopped by the request's state.
  if (freeze && before?.unknown && Date.now() - before.since > REPLAY_MS) {
    return { kind: "notKnown", tooOld: true };
  }
  const body = freeze && before?.unknown ? before.body : build();
  const attempt = reuseOrNewKey(before?.attempt, JSON.stringify(body));
  const sameKey = attempt.key === before?.attempt.key;
  const resend = Boolean(before?.unknown) && sameKey;
  const since = before && resend ? before.since : Date.now();
  // Held as unknown before it leaves: closing the sheet must not lose it.
  hold(store, slot, { attempt, body, unknown: true, since });
  let res: Raw;
  try {
    res = await withTimeout((signal) => send(body, attempt.key, signal), WRITE_TIMEOUT_MS);
  } catch {
    return { kind: "notKnown" };
  }
  const found = answerOf(res, resend);
  // A late answer must not touch what a newer send holds in this slot.
  const owns = store.held.get(slot)?.attempt.key === attempt.key;
  if (owns && (found.kind === "done" || found.kind === "refused")) hold(store, slot, null);
  // A 429 was not looked at; a 425 means this key is already being worked on.
  if (owns && found.kind === "wait") {
    // An earlier unanswered send stays unanswered, even under an older key.
    const unknown = Boolean(before?.unknown) || res.status === 425;
    hold(store, slot, { attempt, body, since, unknown });
  }
  if (res.status === 425) await new Promise((done) => setTimeout(done, BUSY_MS));
  return found;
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

  async function submit(build: () => B): Promise<WriteOffAnswer | undefined> {
    if (sending.current) return undefined;
    sending.current = true;
    setPending(true);
    setAnswer(null);
    try {
      const found = await sendKeyed(store, slot, send, build, freeze);
      setAnswer(found);
      // What the server said it is now stays on screen even if the re-read fails.
      if (found.kind === "done") publish(qc, found.request);
      // Saved, refused (it often changed under the person) or not known: read it all again.
      if (found.kind !== "wait" || found.retryAfter === undefined) invalidateAfterWrite(qc);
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

/** One person's approval of one request, the same slot from its page and from the list. */
export const approveSlot = (tenantId: string | null, userId: string, requestId: string): string =>
  `${tenantId}:${userId}:${requestId}:approve`;

export const sendApprove =
  (ref: WriteOffRef): Send<string[]> =>
  (ids, key, signal) =>
    approveWriteOffRequest(ref, ids, key, signal);

export function useWriteOffDecisions(tenantId: string | null, userId: string, ref: WriteOffRef) {
  const slot = `${tenantId}:${userId}:${ref.requestId}`;
  return {
    approve: useKeyedWrite<string[]>(
      approveSlot(tenantId, userId, ref.requestId),
      sendApprove(ref),
    ),
    reject: useKeyedWrite<string>(`${slot}:reject`, (reason, key, signal) =>
      rejectWriteOffRequest(ref, reason, key, signal),
    ),
    cancel: useKeyedWrite<{ reason: string | null }>(`${slot}:cancel`, (b, key, signal) =>
      cancelWriteOffRequest(ref, b.reason, key, signal),
    ),
  };
}
