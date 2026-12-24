/**
 * RT-1849: the form and result parts every Tier-0 Ask panel shares (extracted from the Manager
 * Sales panel, RT-1541, with no change to what it renders): the store checklist, the suggested
 * question chips, the polite live region with the result area, and the citation focus. Each panel keeps its own copy keys.
 */
import { BusyButton } from "@/components/BusyButton";
import { FilterField as Field, isolate } from "@/components/FilterBar";
import { type MessageKey, useT } from "@/i18n";
import type { AnswerFeedback } from "@/lib/ai-answer-feedback-queries";
import type { NamedPeriod } from "@/lib/ask-follow-up";
import { type ReactNode, useId, useRef } from "react";
import { AnswerRating } from "./AnswerRating";
import { plainName } from "./answerRefs";
import { useAskLink, useAskNow } from "./askLink";
import { QUESTION_MAX } from "./outcome";
import { type Earlier, type ReadFollowUp, useFollowUp } from "./useFollowUp";

/** Opening a citation number opens the source list and focuses that entry. */
export function useCitationFocus() {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const entries = useRef(new Map<number, HTMLLIElement>());
  const open = (n: number) => {
    if (detailsRef.current) detailsRef.current.open = true;
    entries.current.get(n)?.focus();
  };
  return { detailsRef, entries, open };
}

/** A panel behind a closed line naming it, for a page led by a list; open everywhere else. */
export function AskDisclosure({
  collapsed,
  titleKey,
  children,
}: Readonly<{ collapsed: boolean; titleKey: MessageKey; children: ReactNode }>): React.JSX.Element {
  const t = useT();
  if (!collapsed) return <>{children}</>;
  return (
    <details className="ams-disclosure">
      <summary>{t(titleKey)}</summary>
      {children}
    </details>
  );
}

interface PickStore {
  id: string;
  name?: string;
}

export function StoreChecklist({
  stores,
  picked,
  onChange,
}: Readonly<{
  stores: readonly PickStore[];
  picked: readonly string[];
  onChange: (next: string[]) => void;
}>): React.JSX.Element {
  const toggle = (id: string, on: boolean) =>
    onChange(on ? [...picked, id] : picked.filter((p) => p !== id));
  return (
    <div className="ams-stores__list">
      {stores.map((store) => (
        <label key={store.id} className="ams-check">
          <input
            type="checkbox"
            checked={picked.includes(store.id)}
            onChange={(e) => toggle(store.id, e.target.checked)}
          />
          <bdi>{plainName(store.name ?? store.id)}</bdi>
        </label>
      ))}
    </div>
  );
}

export interface Chip<Id extends string> {
  id: Id;
  labelKey: MessageKey;
}

/** A pressed chip is the chosen template; pressing it again clears the choice. */
function TemplateChips<Id extends string>({
  chips,
  chosen,
  onChoose,
}: Readonly<{
  chips: readonly Chip<Id>[];
  chosen: Id | null;
  onChoose: (id: Id | null) => void;
}>): React.JSX.Element {
  const t = useT();
  return (
    <div className="ams-chips">
      {chips.map((chip) => {
        const on = chosen === chip.id;
        return (
          <button
            key={chip.id}
            type="button"
            className={on ? "ams-chip ams-chip--on" : "ams-chip"}
            aria-pressed={on}
            onClick={() => onChoose(on ? null : chip.id)}
          >
            {t(chip.labelKey)}
          </button>
        );
      })}
    </div>
  );
}

/** The polite live region (a short fact, never the figures) and the result area. */
function AskResult({
  resultRef,
  busy,
  announceKey,
  loadingKey,
  children,
}: Readonly<{
  resultRef: React.RefObject<HTMLDivElement | null>;
  busy: boolean;
  announceKey: MessageKey | null;
  loadingKey: MessageKey;
  children: ReactNode;
}>): React.JSX.Element {
  const t = useT();
  return (
    <>
      <output className="sr-only" aria-live="polite" aria-atomic="true">
        {announceKey ? t(announceKey) : ""}
      </output>
      <div ref={resultRef} className="ams-result">
        {busy ? (
          <div className="list-state list-state--loading" aria-busy="true">
            <span className="spinner" aria-hidden="true" />
            <span className="list-state__msg">{t(loadingKey)}</span>
          </div>
        ) : null}
        {children}
      </div>
    </>
  );
}

/** The message keys of the question box. */
interface QuestionCopy {
  label: MessageKey;
  hint: MessageKey;
  ask: MessageKey;
}

/**
 * RT-1850: the optional typed question and the Ask button (extracted from the Shift & Cash panel,
 * RT-1849, unchanged). The text only selects a template server-side; the button is never natively
 * disabled (a busy Ask only ignores activation).
 */
function QuestionBox({
  id,
  copy,
  value,
  maxLength,
  error,
  busy,
  onChange,
}: Readonly<{
  id: string;
  copy: QuestionCopy;
  value: string;
  maxLength: number;
  error: MessageKey | undefined;
  busy: boolean;
  onChange: (value: string) => void;
}>): React.JSX.Element {
  const t = useT();
  return (
    <>
      <Field id={id} label={t(copy.label)} error={error ? t(error) : undefined}>
        <input
          id={id}
          type="text"
          className="input"
          maxLength={maxLength}
          autoComplete="off"
          value={value}
          aria-describedby={`${id}-hint`}
          aria-invalid={error ? true : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
        <p id={`${id}-hint`} className="ams-note">
          {t(copy.hint)}
        </p>
      </Field>
      <div className="ams-actions">
        <BusyButton type="submit" className="btn-primary" busy={busy}>
          {t(copy.ask)}
        </BusyButton>
      </div>
    </>
  );
}

/** A template chip or a typed question; the question only selects a template server-side. */
export type AskChoice<Id extends string> =
  | { kind: "template"; templateId: Id }
  | { kind: "question"; question: string };

/** The message keys of the panel frame. */
export interface FrameCopy {
  title: MessageKey;
  sub: MessageKey;
  chipsLegend: MessageKey;
  question: QuestionCopy;
  loading: MessageKey;
  announceAnswer: MessageKey;
  announceNoAnswer: MessageKey;
}

/** What the frame reads of an outcome: which question was answered, or why it was refused. */
interface FrameOutcome<Id extends string> {
  kind: string;
  answer?: { templateId: Id };
  code?: string;
  followUp?: NamedPeriod;
}

/** RTV-114: the answers given before this one, closed, as they were (nothing is read again). */
function EarlierAnswers<Id extends string, O>({
  answers,
  chips,
  render,
}: Readonly<{
  answers: readonly Earlier<Id, O>[];
  chips: readonly Chip<Id>[];
  render: (outcome: O) => ReactNode;
}>): React.JSX.Element | null {
  const t = useT();
  if (answers.length === 0) return null;
  return (
    <details className="ams-disclosure ams-earlier">
      <summary>{t("askAnywhere.earlier")}</summary>
      <ol className="ams-earlier__list">
        {answers.map(({ key, templateId, said, outcome }) => {
          const chip = chips.find((c) => c.id === templateId);
          return (
            <li key={key}>
              <p className="ams-legend">{chip ? t(chip.labelKey) : <bdi>{said}</bdi>}</p>
              {chip && said !== undefined ? (
                <p className="ams-note">
                  {t("askAnywhere.said", { said: isolate(plainName(said)) })}
                </p>
              ) : null}
              {render(outcome)}
            </li>
          );
        })}
      </ol>
    </details>
  );
}

/** RTV-114: what the shown answer was read from. It names the question, so it can't be taken for another. */
function ReadFrom<Id extends string>({
  said,
  templateId,
  chips,
}: Readonly<{
  said: string;
  templateId: Id | undefined;
  chips: readonly Chip<Id>[];
}>): React.JSX.Element {
  const t = useT();
  const words = isolate(plainName(said));
  const chip = chips.find((c) => c.id === templateId);
  return (
    <p className="ams-note">
      {chip
        ? t("askAnywhere.readFrom", { said: words, question: t(chip.labelKey) })
        : t("askAnywhere.readFromLast", { said: words })}
    </p>
  );
}

/** RTV-78: the questions worth asking after an answer, asked at once with the same scope. */
function NextQuestions<Id extends string>({
  chips,
  onAsk,
}: Readonly<{ chips: readonly Chip<Id>[]; onAsk: (id: Id) => void }>): React.JSX.Element | null {
  const t = useT();
  const titleId = useId();
  if (chips.length === 0) return null;
  return (
    <section className="ams-next" aria-labelledby={titleId}>
      <h3 id={titleId} className="ams-legend">
        {t("askAnywhere.next")}
      </h3>
      <div className="ams-chips">
        {chips.map((chip) => (
          <button
            key={chip.id}
            type="button"
            className="ams-chip"
            // Not the chip of the same words above, which only chooses the question.
            aria-label={t("askAnywhere.nextAsk", { question: t(chip.labelKey) })}
            onClick={() => onAsk(chip.id)}
          >
            {t(chip.labelKey)}
          </button>
        ))}
      </div>
    </section>
  );
}

/** At most this many next questions: more would be the list of suggestions again. */
const NEXT_MAX = 3;

/** The chips of the next questions this page and role offer, in the catalogue's order. */
function nextChips<Id extends string>(
  outcome: FrameOutcome<Id>,
  next: Readonly<Partial<Record<Id, readonly Id[]>>>,
  chips: readonly Chip<Id>[],
): readonly Chip<Id>[] {
  if (outcome.kind !== "answer" || outcome.answer === undefined) return [];
  return (next[outcome.answer.templateId] ?? [])
    .flatMap((id) => chips.find((chip) => chip.id === id) ?? [])
    .slice(0, NEXT_MAX);
}

/**
 * RT-1850: the frame of a Tier-0 Ask panel (extracted from the Shift & Cash panel, RT-1849, with no
 * change to what it renders): the titled section, the form with the panel's own scope part, the
 * chips and the question box, and the live result area holding the panel's outcome.
 */
export function AskFrame<Id extends string, O extends FrameOutcome<Id>>({
  uid,
  featureId,
  copy,
  scope,
  chips,
  choice,
  onChoice,
  choiceError,
  next,
  follow,
  state,
  sentQuestion,
  onSubmit,
  outcome,
}: Readonly<{
  uid: string;
  /** The Ask this panel belongs to, for the rating of its answers. */
  featureId: AnswerFeedback["featureId"];
  copy: FrameCopy;
  scope: ReactNode;
  chips: readonly Chip<Id>[];
  choice: AskChoice<Id> | null;
  onChoice: (choice: AskChoice<Id> | null) => void;
  choiceError: MessageKey | undefined;
  /** What to offer after an answer, by the question answered. Only the page's own chips are shown. */
  next: Readonly<Partial<Record<Id, readonly Id[]>>>;
  /**
   * How a short follow-up ("and yesterday?") moves this panel's controls. Absent where the page
   * itself is the scope: there is nothing to move, and no earlier answer is kept.
   */
  follow?: ReadFollowUp<Id>;
  /** The typed question of the last request; undefined when it was a chip. */
  sentQuestion: string | undefined;
  /** The panel's request state; `outcome` renders a finished one. */
  state: { status: "idle" | "loading" } | { status: "done"; outcome: O };
  onSubmit: (event: React.FormEvent) => void;
  outcome: (outcome: O) => ReactNode;
}>): React.JSX.Element {
  const t = useT();
  const titleId = `${uid}-title`;
  const phase = phaseOf(state);
  const link = useAskLink();
  const { formRef, resultRef, askNow } = useAskNow<AskChoice<Id>>(
    choice,
    onChoice,
    state.status === "done",
  );
  const followUp = useFollowUp<Id, O>(
    state.status === "done" ? state.outcome : null,
    sentQuestion,
    follow,
    (templateId) => askNow({ kind: "template", templateId }),
  );
  const submit = (event: React.FormEvent) => {
    if (phase !== "loading") followUp.submitted();
    onSubmit(event);
  };
  const announce = {
    idle: null,
    loading: copy.loading,
    answer: copy.announceAnswer,
    "no-answer": copy.announceNoAnswer,
  }[phase];
  return (
    <section className="ams" aria-labelledby={titleId}>
      <header className="ams-head">
        <h2 id={titleId} className="surface__section-title">
          {t(copy.title)}
        </h2>
        <p className="content__sub">{t(copy.sub)}</p>
      </header>

      {/* A question is never unsaved work: leaving the page asks nothing. */}
      <form ref={formRef} className="ams-form" onSubmit={submit} noValidate data-dirty-guard="off">
        {scope}
        <fieldset className="ams-fieldset">
          <legend className="ams-legend">{t(copy.chipsLegend)}</legend>
          <TemplateChips
            chips={chips}
            chosen={choice?.kind === "template" ? choice.templateId : null}
            onChoose={(id) => onChoice(id === null ? null : { kind: "template", templateId: id })}
          />
          <QuestionBox
            id={`${uid}-q`}
            copy={copy.question}
            value={choice?.kind === "question" ? choice.question : ""}
            maxLength={QUESTION_MAX}
            error={choiceError}
            busy={phase === "loading"}
            onChange={(value) =>
              onChoice(value === "" ? null : { kind: "question", question: value })
            }
          />
        </fieldset>
      </form>

      <AskResult
        resultRef={resultRef}
        busy={phase === "loading"}
        announceKey={announce}
        loadingKey={copy.loading}
      >
        {state.status === "done" ? (
          <>
            {followUp.readFrom === null ? null : (
              <ReadFrom
                said={followUp.readFrom}
                templateId={state.outcome.answer?.templateId}
                chips={chips}
              />
            )}
            {outcome(state.outcome)}
            {followUp.hint ? <p className="ams-note">{t(followUp.hint)}</p> : null}
            {state.outcome.kind === "answer" && state.outcome.answer ? (
              <AnswerRating featureId={featureId} templateId={state.outcome.answer.templateId} />
            ) : null}
            <NextQuestions
              chips={nextChips(state.outcome, next, chips)}
              onAsk={(templateId) => askNow({ kind: "template", templateId })}
            />
            {state.outcome.code === "unsupported_question" &&
            sentQuestion !== undefined &&
            followUp.hint === null
              ? link?.elsewhere(sentQuestion)
              : null}
          </>
        ) : null}
        <EarlierAnswers answers={followUp.earlier} chips={chips} render={outcome} />
      </AskResult>
    </section>
  );
}

type AskPhase = "idle" | "loading" | "answer" | "no-answer";

/** Where a panel's request stands, for the live region: an answer, or any other outcome. */
function phaseOf(
  state: { status: "idle" | "loading" } | { status: "done"; outcome: { kind: string } },
): AskPhase {
  if (state.status !== "done") return state.status;
  return state.outcome.kind === "answer" ? "answer" : "no-answer";
}
