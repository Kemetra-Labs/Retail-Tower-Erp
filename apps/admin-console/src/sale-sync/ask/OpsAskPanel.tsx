/**
 * RT-1850 (RT-1831 A5b): the sync-doctor Ask/Explain panel (Manager Ops).
 *
 * A read-only, deterministic question box over the current sync and posting state. Its scope comes
 * from the page only: on the Books sync page the page's store filter, on a sale's page that sale and
 * its store. The chips and the optional question (Arabic, English or Arabizi) only select one of the
 * catalogue templates. Each server outcome has its own persistent state. The panel offers no retry,
 * repair or write-off: those stay the human controls of the page.
 *
 * Accessibility: the result lands in a polite live region; the Ask button is never natively
 * disabled (a busy Ask only ignores activation); RTL by logical properties. Nothing is logged, and
 * no question or value is stored.
 */
import { AskFrame, type FrameCopy } from "@/components/ai-answer/AskParts";
import { AskOutcomeView, type OutcomeCopy } from "@/components/ai-answer/OutcomeParts";
import { type MessageKey, useT } from "@/i18n";
import type { ManagerOpsExplainRequest } from "@/lib/ai-manager-ops-queries";
import { useId, useRef, useState } from "react";
import { OpsAnswerView } from "./OpsAnswerView";
import {
  OPS_REFUSAL_COPY,
  type OpsChoice,
  type OpsErrors,
  type OpsPage,
  type OpsPreviousIntent,
  buildOpsRequest,
  opsChipsFor,
  opsStoreOf,
  opsUnavailableView,
  previousIntentOf,
  validateOpsAsk,
} from "./opsAskLogic";
import { useOpsAsk } from "./useOpsAsk";

export interface OpsAskPanelProps {
  page: OpsPage;
  /** `all` store access: only then may "every store" be asked about. */
  tenantWide: boolean;
  /** owner | tenant_admin. */
  role: string;
}

function scopeNoteOf(page: OpsPage): MessageKey {
  if (page.kind === "sale") return "aiManagerOps.sale.note";
  return page.storeId === "" ? "aiManagerOps.sync.noteAll" : "aiManagerOps.sync.note";
}

const FRAME_COPY: FrameCopy = {
  title: "aiManagerOps.title",
  sub: "aiManagerOps.sub",
  chipsLegend: "aiManagerOps.chips.legend",
  question: {
    label: "aiManagerOps.question.label",
    hint: "aiManagerOps.question.hint",
    ask: "aiManagerOps.ask",
  },
  loading: "aiManagerOps.loading",
  announceAnswer: "aiManagerOps.announce.answer",
  announceNoAnswer: "aiManagerOps.announce.noAnswer",
};

export function OpsAskPanel({
  page,
  tenantWide,
  role,
}: Readonly<OpsAskPanelProps>): React.JSX.Element {
  const t = useT();
  const uid = useId();
  const [choice, setChoice] = useState<OpsChoice | null>(null);
  const [errors, setErrors] = useState<OpsErrors>({});
  const { state, ask } = useOpsAsk();
  const last = useRef<ManagerOpsExplainRequest | null>(null);
  const busy = state.status === "loading";
  // What the answer on screen is about, for OPS-06; an OPS-06 answer keeps the intent it explained.
  const [explained, setExplained] = useState<OpsPreviousIntent | null>(null);
  const answered = state.status === "done" && state.outcome.kind === "answer";
  const chips = opsChipsFor(page, answered);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    // OPS-06 is withdrawn when no answer is on screen: its hidden selection is no choice.
    const withdrawn = choice?.kind === "template" && choice.templateId === "OPS-06" && !answered;
    const picked = withdrawn ? null : choice;
    if (withdrawn) setChoice(null);
    const found = validateOpsAsk(page, picked, tenantWide);
    setErrors(found);
    const storeId = opsStoreOf(page, tenantWide);
    if (Object.keys(found).length > 0 || picked === null || storeId === undefined) return;
    // Only an answer on screen can be explained: after a refusal or an error there is none.
    const previous =
      state.status === "done" && state.outcome.kind === "answer"
        ? (previousIntentOf(state.outcome.answer, state.sent) ?? explained)
        : null;
    setExplained(previous);
    last.current = buildOpsRequest(page, picked, storeId, t.locale, previous);
    ask(last.current);
  };
  const retry = () => {
    if (last.current) ask(last.current);
  };
  const copy: OutcomeCopy = {
    retry: "aiManagerOps.retry",
    invalid: "aiManagerOps.error.invalid",
    denied: "aiManagerOps.denied",
    deniedHint: page.kind === "sale" ? "aiManagerOps.deniedHintSale" : "aiManagerOps.deniedHint",
    session: "aiManagerOps.error.session",
    rateLimited: "aiManagerOps.error.rateLimited",
    rateLimitedHint: "aiManagerOps.error.rateLimitedHint",
    generic: "aiManagerOps.error.generic",
  };
  return (
    <AskFrame
      uid={uid}
      copy={FRAME_COPY}
      scope={
        <>
          <p className="ams-note">{t(scopeNoteOf(page))}</p>
          {errors.scope ? (
            <p className="ams-field-error" role="alert">
              {t(errors.scope)}
            </p>
          ) : null}
        </>
      }
      chips={chips}
      choice={choice}
      onChoice={setChoice}
      choiceError={errors.choice}
      state={state}
      onSubmit={submit}
      outcome={(outcome) => (
        <AskOutcomeView
          outcome={outcome}
          copy={copy}
          answer={(answer) => <OpsAnswerView answer={answer} />}
          refusalKey={(code) => OPS_REFUSAL_COPY[code]}
          unavailableView={(code) => opsUnavailableView(code, role)}
          onRetry={retry}
        />
      )}
    />
  );
}
