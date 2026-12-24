/**
 * RTV-64: the stock Ask/Explain panel (Manager Stock).
 *
 * A read-only, deterministic question box over the caller's stock: what is running out, what to
 * reorder, which figures cannot be relied on, and why one product runs out. The store and the
 * product come from the page; the chips and the optional question (Arabic, English or Arabizi) only
 * select one of the catalogue templates. Nothing is logged, and no question or value is stored.
 */
import { AskFrame, type FrameCopy } from "@/components/ai-answer/AskParts";
import { AskOutcomeView, type OutcomeCopy } from "@/components/ai-answer/OutcomeParts";
import { useAskSubmit } from "@/components/ai-answer/useAskSubmit";
import { useT } from "@/i18n";
import {
  type ManagerStockAnswer,
  type StockRefusalCode,
  consoleExplainStock,
} from "@/lib/ai-manager-stock-queries";
import { useId, useState } from "react";
import { StockAnswerView } from "./StockAnswerView";
import {
  MANAGER_STOCK_FEATURE_ID,
  STOCK_NEXT,
  STOCK_REFUSAL_COPY,
  type StockAskPage,
  type StockChoice,
  type StockErrors,
  type StockOutcome,
  type StockScope,
  buildStockRequest,
  classifyStock,
  stockChipsFor,
  stockStoresOf,
  stockUnavailableView,
  validateStockAsk,
} from "./stockAskLogic";

const FRAME_COPY: FrameCopy = {
  title: "aiManagerStock.title",
  sub: "aiManagerStock.sub",
  chipsLegend: "aiManagerStock.chips.legend",
  question: {
    label: "aiManagerStock.question.label",
    hint: "aiManagerStock.question.hint",
    ask: "aiManagerStock.ask",
  },
  loading: "aiManagerStock.loading",
  announceAnswer: "aiManagerStock.announce.answer",
  announceNoAnswer: "aiManagerStock.announce.noAnswer",
};

const OUTCOME_COPY: OutcomeCopy = {
  retry: "aiManagerStock.retry",
  invalid: "aiManagerStock.error.invalid",
  denied: "aiManagerStock.denied",
  deniedHint: "aiManagerStock.deniedHint",
  session: "aiManagerStock.error.session",
  rateLimited: "aiManagerStock.error.rateLimited",
  rateLimitedHint: "aiManagerStock.error.rateLimitedHint",
  generic: "aiManagerStock.error.generic",
};

/** Every state of one stock question: the answer, or why there is none. */
export function StockOutcomeView({
  outcome,
  role,
  storeNames,
  onRetry,
}: Readonly<{
  outcome: StockOutcome;
  role: string;
  storeNames: ReadonlyMap<string, string>;
  onRetry: () => void;
}>): React.JSX.Element {
  return (
    <AskOutcomeView<ManagerStockAnswer, StockRefusalCode>
      outcome={outcome}
      copy={OUTCOME_COPY}
      answer={(answer) => <StockAnswerView answer={answer} storeNames={storeNames} />}
      refusalKey={(code) => STOCK_REFUSAL_COPY[code]}
      unavailableView={(code) => stockUnavailableView(code, role)}
      onRetry={onRetry}
    />
  );
}

export function StockAskPanel({
  page,
  scope,
  role,
  storeNames,
}: Readonly<{
  page: StockAskPage;
  scope: StockScope;
  role: string;
  storeNames: ReadonlyMap<string, string>;
}>): React.JSX.Element {
  const t = useT();
  const uid = useId();
  const [choice, setChoice] = useState<StockChoice | null>(null);
  const [errors, setErrors] = useState<StockErrors>({});
  const { state, ask, retry, sentQuestion } = useAskSubmit(consoleExplainStock, classifyStock);
  const stores = stockStoresOf(page, scope);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (state.status === "loading") return;
    const found = validateStockAsk(choice, stores);
    setErrors(found);
    if (Object.keys(found).length > 0 || choice === null || stores === undefined) return;
    ask(buildStockRequest(page, choice, stores, t.locale));
  };
  return (
    <AskFrame
      uid={uid}
      featureId={MANAGER_STOCK_FEATURE_ID}
      copy={FRAME_COPY}
      scope={
        <>
          <p className="ams-note">
            {t(
              page.productId === null ? "aiManagerStock.note.list" : "aiManagerStock.note.product",
            )}
          </p>
          {errors.scope ? (
            <p className="ams-field-error" role="alert">
              {t(errors.scope)}
            </p>
          ) : null}
        </>
      }
      chips={stockChipsFor(page)}
      choice={choice}
      onChoice={setChoice}
      choiceError={errors.choice}
      next={STOCK_NEXT}
      state={state}
      sentQuestion={sentQuestion}
      onSubmit={submit}
      outcome={(outcome) => (
        <StockOutcomeView outcome={outcome} role={role} storeNames={storeNames} onRetry={retry} />
      )}
    />
  );
}
