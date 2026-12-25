/**
 * RTV-56: the catalog quality Ask/Explain panel (Manager Catalog).
 *
 * A read-only, deterministic question box over the caller's catalog import, unknown-barcode and
 * product-reconciliation facts. Stores come from the page's scope, the batch from the import page's
 * route, and the days of the new-barcodes question from the date fields. The chips and the optional
 * question (Arabic, English or Arabizi) only select one of the catalogue templates. Each server
 * outcome has its own persistent state. Nothing is logged, and no question or value is stored.
 */
import { FilterField as Field } from "@/components/FilterBar";
import { AskFrame, type FrameCopy } from "@/components/ai-answer/AskParts";
import { AskOutcomeView, type OutcomeCopy } from "@/components/ai-answer/OutcomeParts";
import { useAskSubmit } from "@/components/ai-answer/useAskSubmit";
import { useT } from "@/i18n";
import {
  type CatalogRefusalCode,
  type ManagerCatalogAnswer,
  consoleExplainCatalogQuality,
} from "@/lib/ai-manager-catalog-queries";
import { useId, useState } from "react";
import { CatalogAnswerView, CatalogLinks } from "./CatalogAnswerView";
import {
  CATALOG_NEXT,
  CATALOG_REFUSAL_COPY,
  type CatalogAskRole,
  type CatalogChoice,
  type CatalogErrors,
  type CatalogOutcome,
  type CatalogPage,
  type CatalogScope,
  MANAGER_CATALOG_FEATURE_ID,
  type Period,
  buildCatalogRequest,
  catalogChipsFor,
  catalogStoresOf,
  catalogUnavailableView,
  classifyCatalog,
  periodApplies,
  validateCatalogAsk,
} from "./catalogAskLogic";

export interface CatalogAskPanelProps {
  page: CatalogPage;
  scope: CatalogScope;
  role: CatalogAskRole;
  storeNames: ReadonlyMap<string, string>;
}

const FRAME_COPY: FrameCopy = {
  title: "aiManagerCatalog.title",
  sub: "aiManagerCatalog.sub",
  chipsLegend: "aiManagerCatalog.chips.legend",
  question: {
    label: "aiManagerCatalog.question.label",
    hint: "aiManagerCatalog.question.hint",
    ask: "aiManagerCatalog.ask",
  },
  loading: "aiManagerCatalog.loading",
  announceAnswer: "aiManagerCatalog.announce.answer",
  announceNoAnswer: "aiManagerCatalog.announce.noAnswer",
};

const OUTCOME_COPY: OutcomeCopy = {
  retry: "aiManagerCatalog.retry",
  invalid: "aiManagerCatalog.error.invalid",
  denied: "aiManagerCatalog.denied",
  deniedHint: "aiManagerCatalog.deniedHint",
  session: "aiManagerCatalog.error.session",
  rateLimited: "aiManagerCatalog.error.rateLimited",
  rateLimitedHint: "aiManagerCatalog.error.rateLimitedHint",
  generic: "aiManagerCatalog.error.generic",
};

function PeriodFields({
  uid,
  period,
  onChange,
  error,
}: Readonly<{
  uid: string;
  period: Period;
  onChange: (next: Period) => void;
  error: CatalogErrors["period"];
}>): React.JSX.Element {
  const t = useT();
  const field = (name: "from" | "to") => (
    <Field id={`${uid}-${name}`} label={t(`aiManagerCatalog.period.${name}`)}>
      <input
        id={`${uid}-${name}`}
        type="date"
        className="input"
        value={period[name]}
        aria-invalid={error ? true : undefined}
        aria-describedby={`${uid}-period-note`}
        onChange={(e) => onChange({ ...period, [name]: e.target.value })}
      />
    </Field>
  );
  return (
    <fieldset className="ams-stores">
      <legend className="ams-label">{t("aiManagerCatalog.period.legend")}</legend>
      <div className="ams-row">
        {field("from")}
        {field("to")}
      </div>
      <p id={`${uid}-period-note`} className="ams-note">
        {t("aiManagerCatalog.period.note")}
      </p>
      {error ? (
        <p className="ams-field-error" role="alert">
          {t(error)}
        </p>
      ) : null}
    </fieldset>
  );
}

/** Every state of one catalog question: the answer, or why there is none, and where to act. */
export function CatalogOutcomeView({
  outcome,
  role,
  storeNames,
  onRetry,
}: Readonly<{
  outcome: CatalogOutcome;
  role: string;
  storeNames: ReadonlyMap<string, string>;
  onRetry: () => void;
}>): React.JSX.Element {
  return (
    <>
      <AskOutcomeView<ManagerCatalogAnswer, CatalogRefusalCode>
        outcome={outcome}
        copy={OUTCOME_COPY}
        answer={(answer) => <CatalogAnswerView answer={answer} storeNames={storeNames} />}
        refusalKey={(code) => CATALOG_REFUSAL_COPY[code]}
        unavailableView={(code) => catalogUnavailableView(code, role)}
        onRetry={onRetry}
      />
      {outcome.links ? <CatalogLinks links={outcome.links} /> : null}
    </>
  );
}

export function CatalogAskPanel({
  page,
  scope,
  role,
  storeNames,
}: Readonly<CatalogAskPanelProps>): React.JSX.Element {
  const t = useT();
  const uid = useId();
  const [choice, setChoice] = useState<CatalogChoice | null>(null);
  const [period, setPeriod] = useState<Period>({ from: "", to: "" });
  const [errors, setErrors] = useState<CatalogErrors>({});
  const { state, ask, retry, sentQuestion } = useAskSubmit(
    consoleExplainCatalogQuality,
    classifyCatalog,
  );

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (state.status === "loading") return;
    const found = validateCatalogAsk(page, choice, scope, period);
    setErrors(found);
    const stores = catalogStoresOf(scope);
    if (Object.keys(found).length > 0 || choice === null || stores === undefined) return;
    ask(buildCatalogRequest(page, choice, stores, t.locale, period));
  };
  const render = (outcome: CatalogOutcome) => (
    <CatalogOutcomeView outcome={outcome} role={role} storeNames={storeNames} onRetry={retry} />
  );
  return (
    <AskFrame
      uid={uid}
      featureId={MANAGER_CATALOG_FEATURE_ID}
      copy={FRAME_COPY}
      scope={
        <>
          <p className="ams-note">
            {t(
              page.kind === "import"
                ? "aiManagerCatalog.note.import"
                : "aiManagerCatalog.note.products",
            )}
          </p>
          {errors.scope ? (
            <p className="ams-field-error" role="alert">
              {t(errors.scope)}
            </p>
          ) : null}
          {periodApplies(page, choice) ? (
            <PeriodFields uid={uid} period={period} onChange={setPeriod} error={errors.period} />
          ) : null}
        </>
      }
      chips={catalogChipsFor(page, role)}
      choice={choice}
      onChoice={setChoice}
      choiceError={errors.choice}
      next={CATALOG_NEXT}
      state={state}
      sentQuestion={sentQuestion}
      onSubmit={submit}
      outcome={render}
    />
  );
}
