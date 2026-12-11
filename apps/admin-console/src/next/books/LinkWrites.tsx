import { type T, useT } from "@/i18n";
import { type MappingFailure, type MappingOp, failureKey } from "@/lib/erpMappingLogic";
import type { ListView, MappingMutation, MutationOutcome } from "@/lib/useErpMappings";
import { type ReactNode, useRef, useState } from "react";
import type { usePanel } from "../panel/usePanel";
import type { CursorList } from "./Queue";
import { type Shown, WriteDialog } from "./Writes";
import type { BooksCopy } from "./copy";

/**
 * RT-1789 (Books W2) what the link writes share (RT-1746 plan 3.4). Each is the classic mapping
 * write (`lib/useErpMappings`): no Idempotency-Key, the version on screen, sent once per confirm and
 * never retried by the console. After a 409, a 404 or an unknown outcome the hook reads the lists
 * again, so the row behind shows what the server holds now. An answer that may have applied reads
 * "Not confirmed: read the row again", and every answer except a 429 or a rejected value is final:
 * the dialog or Sheet then offers only Close.
 */

/** A write as a Books view holds it: the last answer stays until the next ask. */
export interface LinkWrite<V> {
  op: MappingOp;
  pending: boolean;
  outcome: MutationOutcome<unknown> | undefined;
  /** Sends once; resolves with the answer (undefined when one was already in flight). */
  send: (vars: V) => Promise<MutationOutcome<unknown> | undefined>;
  reset: () => void;
}

export function useLinkWrite<V, P>(op: MappingOp, mutation: MappingMutation<V, P>): LinkWrite<V> {
  const [outcome, setOutcome] = useState<MutationOutcome<unknown> | undefined>();
  // Set at once, not on the next render: two clicks before React re-renders send one request.
  const inFlight = useRef(false);
  return {
    op,
    pending: mutation.pending,
    outcome,
    send: (vars) => {
      if (inFlight.current || mutation.pending) return Promise.resolve(undefined);
      inFlight.current = true;
      setOutcome(undefined);
      return new Promise((resolve) => {
        mutation.run(vars, (o) => {
          inFlight.current = false;
          setOutcome(o);
          resolve(o);
        });
      });
    },
    reset: () => {
      setOutcome(undefined);
      mutation.reset();
    },
  };
}

/** A 429 was not applied, and a rejected value can be corrected: both may be sent again. */
const OPEN_KINDS: ReadonlySet<MappingFailure["kind"]> = new Set(["rate-limited", "validation"]);

export function isFinal(outcome: MutationOutcome<unknown> | undefined): boolean {
  return outcome !== undefined && (outcome.ok || !OPEN_KINDS.has(outcome.failure.kind));
}

const WARN_KINDS: ReadonlySet<MappingFailure["kind"]> = new Set([
  "conflict",
  "not-found",
  "rate-limited",
  "validation",
]);

export function linkShown(
  c: BooksCopy,
  t: T,
  write: Pick<LinkWrite<unknown>, "op" | "outcome">,
  done: string,
): Shown | undefined {
  const o = write.outcome;
  if (o === undefined) return undefined;
  if (o.ok) return { tone: "ok", text: done };
  const f = o.failure;
  if (f.kind === "unknown")
    return { tone: "warn", text: c.linkUnconfirmed, requestId: f.requestId };
  const key = failureKey(write.op, f);
  const text =
    f.kind === "rate-limited" && f.retryAfter !== undefined
      ? t(key, { seconds: f.retryAfter })
      : t(key);
  return { tone: WARN_KINDS.has(f.kind) ? "warn" : "crit", text, requestId: f.requestId };
}

/** A confirm or retire of one link: the dialog names the link and the version it was read at. */
export function LinkDialog<V>({
  c,
  title,
  confirm,
  done,
  destructive,
  write,
  vars,
  onClose,
  children,
}: Readonly<{
  c: BooksCopy;
  title: string;
  confirm: string;
  /** What a success reads. */
  done: string;
  destructive?: boolean;
  write: LinkWrite<V>;
  vars: V;
  onClose: () => void;
  children: ReactNode;
}>): React.JSX.Element {
  const t = useT();
  return (
    <WriteDialog
      c={c}
      words={{ title, confirm, cancel: t("common.cancel") }}
      destructive={destructive}
      pending={write.pending}
      shown={linkShown(c, t, write, done)}
      again={false}
      finished={isFinal(write.outcome)}
      onConfirm={() => void write.send(vars)}
      onClose={onClose}
    >
      {children}
    </WriteDialog>
  );
}

// --- The Links view's sections share --------------------------------------------------

export type LinksPanel = ReturnType<typeof usePanel>;

export const ITEMS_H = "d-books-items-h";
export const WH_H = "d-books-wh-h";
export const TRANSIT_H = "d-books-transit-h";
export const ITEM_OPENER = "d-books-link-item";
export const STORE_OPENER = "d-books-link-store";
export const TRANSIT_OPENER = "d-books-link-transit";

/** A mapping list in the shape the Books list parts take. */
export function cursorOf<T>(view: ListView<T>): CursorList<T> {
  return {
    rows: view.rows,
    isLoading: view.isLoading,
    error: view.failure,
    inlineError: view.moreFailure ?? view.staleFailure,
    hasMore: view.hasMore,
    isFetchingNextPage: view.loadingMore,
    loadMore: view.loadMore,
    // A failed page is read again; any other failure re-reads the list.
    retry: view.moreFailure ? view.loadMore : view.retry,
  };
}
