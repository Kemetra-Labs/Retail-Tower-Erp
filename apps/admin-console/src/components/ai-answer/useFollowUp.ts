/**
 * RTV-114: a short follow-up under an answer ("and yesterday?", "and Maadi?") asks the last answered
 * question again. The panel says how its own controls move; this hook only remembers which question
 * was answered last, and the answers above it. All of it lives in memory while the panel is open:
 * nothing is stored, logged or put in the URL, and a changed tenant remounts the panel.
 */
import type { MessageKey } from "@/i18n";
import type { NamedPeriod } from "@/lib/ask-follow-up";
import { useLayoutEffect, useRef, useState } from "react";

/** What refused words said, and the question they followed. */
interface FollowUpWords<Id extends string> {
  said: string;
  period: NamedPeriod | undefined;
  last: Id;
}

/** Move the panel's own controls and ask, or say why the last question cannot be asked that way. */
type FollowUpStep<Id extends string> = { move: () => void; ask: Id } | { hint: MessageKey };
export type ReadFollowUp<Id extends string> = (words: FollowUpWords<Id>) => FollowUpStep<Id> | null;

interface Outcome<Id extends string> {
  kind: string;
  answer?: { templateId: Id };
  code?: string;
  followUp?: NamedPeriod;
}

export interface Earlier<Id extends string, O> {
  key: number;
  templateId: Id;
  /** The words typed for it; undefined when it was a suggested question. */
  said: string | undefined;
  outcome: O;
}

/** The answers kept above the newest one. */
const EARLIER_MAX = 5;

export function useFollowUp<Id extends string, O extends Outcome<Id>>(
  outcome: O | null,
  sentQuestion: string | undefined,
  read: ReadFollowUp<Id> | undefined,
  askAgain: (templateId: Id) => void,
): {
  hint: MessageKey | null;
  /** The words the shown answer was read from, when they were a follow-up. */
  readFrom: string | null;
  earlier: readonly Earlier<Id, O>[];
  /** Call when the form is submitted: only the submit this hook made belongs to the words. */
  submitted: () => void;
} {
  const [answers, setAnswers] = useState<readonly Earlier<Id, O>[]>([]);
  const asking = useRef<string | null>(null);
  const asked = useRef<string | null>(null);
  const seen = useRef<O | null>(null);
  const last = answers[0];
  const refused = outcome?.code === "unsupported_question" && sentQuestion !== undefined;
  const step =
    refused && last && read
      ? read({ said: sentQuestion, period: outcome.followUp, last: last.templateId })
      : null;

  // Before paint, so a refusal that is about to be asked again is never seen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each outcome is handled once, when it arrives.
  useLayoutEffect(() => {
    if (!read || outcome === null || seen.current === outcome) return;
    seen.current = outcome;
    if (outcome.kind === "answer" && outcome.answer) {
      const { templateId } = outcome.answer;
      const said = sentQuestion ?? asked.current ?? undefined;
      setAnswers((all) =>
        [{ key: (all[0]?.key ?? 0) + 1, templateId, said, outcome }, ...all].slice(
          0,
          EARLIER_MAX + 1,
        ),
      );
    } else if (step && "move" in step && sentQuestion !== undefined) {
      asking.current = sentQuestion;
      step.move();
      askAgain(step.ask);
    }
  }, [outcome]);

  const current = last?.outcome === outcome ? last : undefined;
  return {
    hint: step && "hint" in step ? step.hint : null,
    readFrom: current && sentQuestion === undefined ? (current.said ?? null) : null,
    earlier: current ? answers.slice(1) : answers,
    submitted: () => {
      asked.current = asking.current;
      asking.current = null;
    },
  };
}
