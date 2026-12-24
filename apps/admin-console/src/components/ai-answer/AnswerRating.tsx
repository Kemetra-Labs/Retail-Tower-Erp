/**
 * RTV-85: "was this answer right?" under an answer of any Ask.
 *
 * One press says it was right; "no" asks what was wrong, from a fixed list with a way out of it, and
 * sends one rating. There is no text box: the question, the figures and the store are never sent. The
 * frame unmounts this with its answer, so each answer starts unrated.
 */
import { type MessageKey, useT } from "@/i18n";
import { type AnswerFeedback, consoleRateAiAnswer } from "@/lib/ai-answer-feedback-queries";
import { type KeyedAttempt, reuseOrNewKey } from "@/lib/idempotency-key";
import { useRateLimit } from "@/lib/useRateLimit";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useTenantBound } from "./useTenantBound";

type Verdict = Pick<AnswerFeedback, "verdict" | "reason">;
type Option = readonly [label: MessageKey, verdict: Verdict];

const REASONS: readonly Option[] = [
  ["askRating.reason.figure", { verdict: "wrong", reason: "figure_wrong" }],
  ["askRating.reason.other", { verdict: "wrong", reason: "other_question" }],
  ["askRating.reason.unclear", { verdict: "wrong", reason: "not_clear" }],
  ["askRating.reason.none", { verdict: "wrong" }],
];

export function AnswerRating({
  featureId,
  templateId,
}: Readonly<Pick<AnswerFeedback, "featureId" | "templateId">>): React.JSX.Element {
  const t = useT();
  const titleId = useId();
  const box = useRef<HTMLElement>(null);
  const bound = useTenantBound();
  const { active: mustWait } = useRateLimit();
  // A retry of the same rating keeps its key, so a lost response cannot record it twice.
  const attempt = useRef<KeyedAttempt | null>(null);
  const [asksWhy, setAsksWhy] = useState(false);
  const { mutate, isPending, isSuccess, isError } = useMutation({
    mutationFn: async (verdict: Verdict) => {
      const body = { featureId, templateId, ...verdict };
      const { fingerprint, key } = reuseOrNewKey(attempt.current, JSON.stringify(body));
      attempt.current = { fingerprint, key };
      const { status } = await bound(() => consoleRateAiAnswer(body, key), { status: 0 });
      if (status >= 500) attempt.current = null;
      if (status !== 204) throw new Error("not saved");
    },
  });

  // The pressed button is gone with its step: the keyboard and the screen reader go to the new one.
  const step = isSuccess ? "thanks" : asksWhy ? "why" : "ask";
  useEffect(() => {
    if (step !== "ask") box.current?.focus();
  }, [step]);

  const button = (label: MessageKey, onClick: () => void) => (
    <button key={label} type="button" className="ams-chip" disabled={mustWait} onClick={onClick}>
      {t(label)}
    </button>
  );
  const send = (verdict: Verdict) => {
    if (!isPending) mutate(verdict);
  };
  return (
    <section ref={box} tabIndex={-1} className="ams-next" aria-labelledby={titleId}>
      <h3 id={titleId} className="ams-legend">
        {t(`askRating.${step}`)}
      </h3>
      {step === "ask" ? (
        <div className="ams-chips">
          {button("askRating.yes", () => send({ verdict: "right" }))}
          {button("askRating.no", () => setAsksWhy(true))}
        </div>
      ) : null}
      {step === "why" ? (
        <div className="ams-chips">
          {REASONS.map(([label, verdict]) => button(label, () => send(verdict)))}
        </div>
      ) : null}
      {isError ? (
        <p className="ams-field-error" role="alert">
          {t("askRating.failed")}
        </p>
      ) : null}
      {isSuccess ? null : <p className="ams-note">{t("askRating.note")}</p>}
    </section>
  );
}
