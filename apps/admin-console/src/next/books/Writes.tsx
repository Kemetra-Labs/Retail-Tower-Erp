import type { MessageKey, T } from "@/i18n";
import { useRateLimit } from "@/lib/useRateLimit";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { Ic } from "../icons";
import { useTodayCopy } from "../today/copy";
import { Button, Overlay, Scrim, useOverlayFocus } from "../ui";
import type { BooksCopy } from "./copy";

/**
 * RT-1786 (Books W1) the parts the Books writes share (RT-1746 plan 3.4): the confirm dialog, the
 * outcome line and how a refusal reads. Each write is the classic one (same hook, same
 * Idempotency-Key rule): a lost answer, a 5xx or a 429 keeps the key, so "Confirm again" replays the
 * same write and the server never runs it twice; any answered outcome ends the key. A final
 * answer (the classic "finished" rule: done, conflict, not found) leaves only Close; after a
 * refusal that fixes nothing yet (rejected, forbidden, key conflict) the operator may try again
 * with a new key. Words come from the classic catalog by key; only the "not confirmed"
 * sentence is Books' own.
 */

type OutcomeTone = "ok" | "warn" | "crit";

/** An answer as the operator reads it. */
export interface Shown {
  tone: OutcomeTone;
  text: string;
  requestId?: string;
}

/** A refusal or an answer that may have applied, as the classic hooks classify them. */
interface Refusal {
  kind: string;
  messageKey: MessageKey;
  requestId?: string;
  retryAfter?: number;
}

/** Answers that ask for attention rather than say something is wrong. */
const WARN = new Set(["conflict", "key-conflict", "rate-limited", "refused"]);

export function refusalShown(c: BooksCopy, t: T, o: Refusal): Shown {
  if (o.kind === "unconfirmed")
    return { tone: "warn", text: c.unconfirmed, requestId: o.requestId };
  const text =
    o.kind === "rate-limited" && o.retryAfter
      ? t(o.messageKey, { count: o.retryAfter })
      : t(o.messageKey);
  return { tone: WARN.has(o.kind) ? "warn" : "crit", text, requestId: o.requestId };
}

/** A persistent line with the server's answer (a failure is a banner, not a toast). */
export function OutcomeLine({ shown }: Readonly<{ shown: Shown }>): React.JSX.Element {
  const today = useTodayCopy();
  const ok = shown.tone === "ok";
  return (
    <div
      className={
        ok ? "d-linebanner d-books-outcome" : "d-linebanner d-linebanner--warn d-books-outcome"
      }
      role={ok ? "status" : "alert"}
    >
      <Ic name={ok ? "check" : "alert"} size="sm" />
      <span className="sp">
        {shown.text}
        {shown.requestId ? (
          <>
            {" "}
            {today.requestId}: <bdi className="d-mono">{shown.requestId}</bdi>
          </>
        ) : null}
      </span>
    </div>
  );
}

/** What a dialog's footer offers: the write (first or again), or only Close once it is answered. */
interface DialogWords {
  title: string;
  confirm: string;
  cancel: string;
}

/**
 * The confirm of one keyed write. Focus starts on the safe choice; Escape and the backdrop cancel,
 * except while the write is in flight. The confirm is held while it is in flight or while the shared
 * Retry-After window runs, so a double click sends one request. Once the answer is final the footer
 * offers only Close, and focus moves to it.
 */
export function WriteDialog({
  c,
  words,
  destructive,
  pending,
  shown,
  again,
  finished,
  onConfirm,
  onClose,
  children,
}: Readonly<{
  c: BooksCopy;
  words: DialogWords;
  destructive?: boolean;
  pending: boolean;
  shown: Shown | undefined;
  /** The last answer may have applied (unconfirmed, 429): the confirm replays the same key. */
  again: boolean;
  finished: boolean;
  onConfirm: () => void;
  onClose: () => void;
  children: ReactNode;
}>): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const hid = useId();
  const bid = useId();
  const waiting = useRateLimit().active;
  const close = () => {
    if (!pending) onClose();
  };
  useOverlayFocus(ref, close, "[data-cancel]");
  // The confirm that had focus is gone once the answer is final: Close takes it.
  useEffect(() => {
    if (finished) ref.current?.querySelector<HTMLElement>("[data-cancel]")?.focus();
  }, [finished]);
  return (
    <Overlay>
      <Scrim onClose={close} />
      <div
        ref={ref}
        className="d-dialog d-books-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={hid}
        aria-describedby={bid}
        aria-busy={pending || undefined}
      >
        <div className="d-dialog__b">
          <h2 id={hid}>{words.title}</h2>
          <div id={bid}>{children}</div>
          {shown ? <OutcomeLine shown={shown} /> : null}
        </div>
        <div className="d-dialog__f">
          {finished ? (
            <Button data-cancel="" onClick={onClose}>
              {c.close}
            </Button>
          ) : (
            <>
              <Button data-cancel="" onClick={close} disabled={pending}>
                {words.cancel}
              </Button>
              <Button
                variant={destructive ? "destructive" : "primary"}
                onClick={onConfirm}
                aria-busy={pending || undefined}
                disabled={pending || waiting}
              >
                {again ? c.confirmAgain : words.confirm}
              </Button>
            </>
          )}
        </div>
      </div>
    </Overlay>
  );
}

/**
 * After a dialog closes, focus goes back to its opener; when the answer removed the opener (the
 * record is no longer open or repairable), it goes to the actions heading instead of the page.
 */
export function useFocusHeadingWhenLost(asking: boolean, headingId: string): void {
  const was = useRef(asking);
  useEffect(() => {
    if (was.current && !asking) {
      const active = document.activeElement;
      if (active === null || active === document.body) {
        document.getElementById(headingId)?.focus({ preventScroll: true });
      }
    }
    was.current = asking;
  }, [asking, headingId]);
}
