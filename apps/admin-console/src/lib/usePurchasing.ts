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
import { useEffect, useState, useSyncExternalStore } from "react";
import { errorBodyOf, errorCodeOf, requestIdOf } from "./backend-envelope";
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

export function readFailureOf(res: { status: number; error?: unknown }): ReadFailure {
  const requestId = requestIdOf(res.error);
  if (res.status === 401) return new ReadFailure({ kind: "session", requestId });
  if (res.status === 404) return new ReadFailure({ kind: "notAvailable", requestId });
  return new ReadFailure({ kind: "generic", requestId });
}

export const readErrorOf = (error: unknown): ReadError | undefined => {
  if (!error) return undefined;
  return error instanceof ReadFailure ? error.detail : { kind: "generic" };
};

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
      if (res.status >= 400 || !res.data) throw readFailureOf(res);
      return res.data;
    },
    getNextPageParam: (last: PurchasingPage<T>) => last.nextPageToken || undefined,
  });
  const rows = (query.data?.pages ?? []).flatMap((p) => p.items);
  const error = readErrorOf(query.error);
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
  /** `error.details` of the last refusal, when the server sent any. */
  refusalDetails?: unknown;
  /** Sends `body` under this action's key; resolves to the stored document on success. */
  submit: (body: object) => Promise<D | undefined>;
  /** The body sent without a conclusive answer yet, also by an earlier mount: it may be recorded. */
  unclear?: object;
  /** How many writes of this action were recorded, whichever mount sent them. */
  recorded: number;
  /** The person saw that it was not recorded: the next write is a new one. Not while one is running. */
  forget: () => void;
}

/**
 * RT-1759 attempts held per query client by tenant and slot (`<tenant>:receipt:<store>`),
 * outside the component: a store or section switch remounts the screen, and an unclear write must
 * still resend its own key, never a new one. The server scopes keys by user and tenant, so a key
 * left after sign-out is never replayed for someone else.
 */
const attemptsByClient = new WeakMap<QueryClient, Map<string, Attempt>>();

const EARLIER_REFUSED: MessageKey = "purchasing.errors.earlierRefused";

type Answered = Pick<WriteState<unknown>, "banner" | "refusalDetails">;
interface Progress extends Answered {
  pending: boolean;
  unclear?: object;
  recorded: number;
}

/**
 * One action's key and progress. Every mount of its form reads the same progress, so a form that was
 * remounted during a send can neither send again beside it nor miss how it ended.
 */
class Attempt extends KeyedAttempt {
  progress: Progress = { pending: false, recorded: 0 };
  private listeners = new Set<() => void>();
  private settledBody?: object;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly read = (): Progress => this.progress;

  /** Whether `body` may go out now; one already settled is a click on a form about to change. */
  accepts(body: object): boolean {
    return !this.progress.pending && body !== this.settledBody;
  }

  start(body: object): void {
    this.show({ pending: true, unclear: body, recorded: this.progress.recorded });
  }

  /** The answer was unclear: the key and the body stay. */
  hold(answered: Answered): void {
    this.show({ ...this.progress, pending: false, ...answered });
  }

  /** The answer was conclusive, or the person gave the write up: the next one gets a new key. */
  conclude(recorded: boolean, answered: Answered = {}): void {
    this.settle();
    this.settledBody = this.progress.unclear;
    // Its own words mean nothing on the next, empty form: say only that it was refused.
    const unread = Boolean(answered.banner) && this.listeners.size === 0;
    this.show({
      ...(unread ? { banner: { variant: "danger", messageKey: EARLIER_REFUSED } } : answered),
      pending: false,
      recorded: this.progress.recorded + (recorded ? 1 : 0),
    });
  }

  /** The form closed: its message goes, what may be recorded stays. */
  clearMessage(): void {
    const { pending, unclear, recorded, banner } = this.progress;
    if (!pending && banner) this.show({ pending, unclear, recorded });
  }

  private show(progress: Progress): void {
    this.progress = progress;
    for (const listener of this.listeners) listener();
  }
}

/**
 * Whether an answer settles a write whose earlier answer was unclear. The server checks the session,
 * the role and the store before the key, so a 401, 403 or 404 says nothing about the earlier try.
 */
const isConclusive = (status: number): boolean =>
  (status >= 200 && status < 300) || status === 400 || status === 409 || status === 422;

/** A resend's answer that settles nothing keeps the write unclear, whatever it says itself. */
function answerOf(status: number, error: unknown, wasUnclear: boolean): WriteOutcome {
  const requestId = requestIdOf(error);
  const outcome = classifyWrite(status, errorCodeOf(error), requestId);
  if (outcome.kind !== "refused" || !wasUnclear || isConclusive(status)) return outcome;
  const messageKey =
    status === 401 ? "purchasing.errors.sessionUnclear" : "purchasing.errors.retry";
  return { kind: "retryable", messageKey, requestId };
}

/** The answer, or a rejection after `ms`: then the write is unclear, not failed, and may go through. */
async function withinLimit<T>(answer: Promise<T>, ms: number | undefined): Promise<T> {
  if (ms === undefined) return answer;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("purchasing-write-no-answer")), ms);
  });
  try {
    return await Promise.race([answer, limit]);
  } finally {
    clearTimeout(timer);
  }
}

function heldAttempt(qc: QueryClient, slot: string): Attempt {
  let held = attemptsByClient.get(qc);
  if (!held) {
    held = new Map();
    attemptsByClient.set(qc, held);
  }
  let attempt = held.get(slot);
  if (!attempt) {
    attempt = new Attempt();
    held.set(slot, attempt);
  }
  return attempt;
}

export function usePurchasingWrite<D>(
  tenantId: string | null,
  send: (body: never, idempotencyKey: string) => Promise<WriteResult<D>>,
  slot?: string,
  /** Only for a form that stays locked while its write is unclear. */
  answerLimitMs?: number,
): WriteState<D> {
  const queryClient = useQueryClient();
  const [own] = useState(() => new Attempt());
  const attempt = slot ? heldAttempt(queryClient, `${tenantId}:${slot}`) : own;
  const progress = useSyncExternalStore(attempt.subscribe, attempt.read);
  useEffect(() => () => attempt.clearMessage(), [attempt]);

  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: purchasingKeys.all(tenantId) });

  /** The answer came after the limit: a recorded write is recorded, unless a resend is asking. */
  function late(body: object, status: number): void {
    if (status < 200 || status >= 300) return;
    const { pending, unclear } = attempt.progress;
    if (!pending && unclear === body) attempt.conclude(true);
    refresh();
  }

  async function submit(body: object): Promise<D | undefined> {
    if (!attempt.accepts(body)) return undefined;
    const fingerprint = JSON.stringify(body);
    const { unclear } = attempt.progress;
    const wasUnclear = unclear !== undefined && JSON.stringify(unclear) === fingerprint;
    const key = attempt.keyFor(fingerprint);
    attempt.start(body);
    let outcome: WriteOutcome;
    let data: D | undefined;
    let refusalDetails: unknown;
    try {
      const answer = send(body as never, key);
      let waiting = true;
      answer.then(
        (res) => waiting || late(body, res.status),
        () => undefined,
      );
      const res = await withinLimit(answer, answerLimitMs).finally(() => {
        waiting = false;
      });
      data = res.data;
      outcome = answerOf(res.status, res.error, wasUnclear);
      refusalDetails = (errorBodyOf(res.error) as { details?: unknown } | undefined)?.details;
    } catch {
      outcome = { kind: "retryable", messageKey: "purchasing.errors.retry" };
    }
    if (outcome.kind === "ok") {
      attempt.conclude(true);
      refresh();
      return data;
    }
    const { messageKey, requestId } = outcome;
    if (outcome.kind === "retryable") {
      attempt.hold({ banner: { variant: "warning", messageKey, requestId } });
    } else {
      attempt.conclude(false, {
        banner: { variant: "danger", messageKey, requestId },
        refusalDetails,
      });
    }
    return undefined;
  }

  function forget(): void {
    if (!attempt.progress.pending) attempt.conclude(false);
  }

  return { ...progress, submit, forget };
}

/** What `slot` sent without a conclusive answer, to open its form on it. */
export function useUnclearWrite<B>(tenantId: string | null, slot: string): B | undefined {
  return heldAttempt(useQueryClient(), `${tenantId}:${slot}`).progress.unclear as B | undefined;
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
