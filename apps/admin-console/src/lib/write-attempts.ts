/**
 * RTV-137: which command and key a form sends next, and what is still unknown about the last ones.
 * An attempt whose result is unknown stays "in doubt" until a recorded answer: going back to those
 * details reuses its key, and a later refusal never hides that it may have been recorded. Shared by
 * the tracking, stock status and transfer writes. Pure: no client, no React.
 */
import type { KeyedAttempt } from "@/lib/idempotency-key";

/** What an attempt in doubt leaves on a later answer: its server reference, if any. */
export interface Doubt {
  requestId?: string;
}

/** The attempts still in doubt besides an answer, oldest first. Never empty: absent instead. */
export type Doubts = readonly Doubt[];

type Outcome =
  | { kind: "recorded"; earlier?: Doubts }
  | { kind: "failed"; requestId?: string; earlier?: Doubts }
  | { kind: "rejected"; code?: string; earlier?: Doubts };

const withEarlier = <O extends Outcome>(outcome: O, doubts: Doubts): O =>
  doubts.length > 0 ? { ...outcome, earlier: doubts } : outcome;

export class WriteAttempts<H extends KeyedAttempt> {
  private held: H | null = null;
  /** Every attempt whose result is unknown, oldest first, until something is recorded. */
  private inDoubt: { attempt: H; doubt: Doubt }[] = [];

  /** The attempt for these details: one in doubt or the last one when they match, else a new one. */
  next(fingerprint: string, start: () => H): H {
    const known = [...this.inDoubt.map((d) => d.attempt), this.held];
    this.held = known.find((a) => a?.fingerprint === fingerprint) ?? start();
    return this.held;
  }

  /** Takes the answer of the last attempt; it comes back with what is still unknown besides it. */
  settle<O extends Outcome>(outcome: O): O {
    const attempt = this.held;
    const own = this.inDoubt.find((d) => d.attempt === attempt);
    const others = this.inDoubt.filter((d) => d !== own);
    const besides = others.map((d) => d.doubt);
    if (outcome.kind === "recorded") {
      // The others are still unknown, so the answer says so. Their keys end here: one kept past
      // this point would answer a later, really new command with the old one's result.
      this.held = null;
      this.inDoubt = [];
      return withEarlier(outcome, besides);
    }
    if (outcome.kind === "failed") {
      // A resend that got no answer at all keeps the reference of the try before it.
      const requestId = outcome.requestId ?? own?.doubt.requestId;
      if (attempt) this.inDoubt = [...others, { attempt, doubt: { requestId } }];
      return withEarlier({ ...outcome, requestId }, besides);
    }
    if (outcome.code === "idempotency_key_conflict") {
      // The key itself is spent: these details need a fresh one.
      this.held = null;
      this.inDoubt = others;
    }
    return withEarlier(
      outcome,
      this.inDoubt.map((d) => d.doubt),
    );
  }

  /** Whether these details are ones to resend: any in doubt, else the last ones sent. */
  holds(fingerprint: string): boolean {
    if (this.inDoubt.length === 0) return this.held?.fingerprint === fingerprint;
    return this.inDoubt.some((d) => d.attempt.fingerprint === fingerprint);
  }
}

/** Whether something sent from this form may have been recorded without a confirmation. */
export function isUnresolved(outcome: Outcome | null): boolean {
  return outcome?.kind === "failed" || (outcome?.kind === "rejected" && Boolean(outcome.earlier));
}

/** What stays on screen once a refusal no longer describes the input: only an open doubt. */
export function withoutRefusal<O extends Outcome>(
  outcome: O | null,
): O | Extract<Outcome, { kind: "failed" }> | null {
  if (outcome?.kind !== "rejected") return outcome;
  const doubts = outcome.earlier ?? [];
  const last = doubts.at(-1);
  if (!last) return null;
  return withEarlier({ kind: "failed", requestId: last.requestId }, doubts.slice(0, -1));
}

/** The references of the attempts in doubt, on one line; undefined when the server gave none. */
export function doubtReferences(doubts: Doubts): string | undefined {
  return doubts.flatMap((d) => d.requestId ?? []).join(" · ") || undefined;
}
