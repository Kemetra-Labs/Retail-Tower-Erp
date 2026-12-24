/**
 * RT-1849: the form and result parts every Tier-0 Ask panel shares (extracted from the Manager
 * Sales panel, RT-1541, with no change to what it renders): the store checklist, the suggested
 * question chips, the polite live region with the result area, and the citation focus. Each panel keeps its own copy keys.
 */
import { BusyButton } from "@/components/BusyButton";
import { FilterField as Field } from "@/components/FilterBar";
import { type MessageKey, useT } from "@/i18n";
import { type ReactNode, useRef } from "react";
import { plainName } from "./answerRefs";
import { QUESTION_MAX } from "./outcome";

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
export function TemplateChips<Id extends string>({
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
export function AskResult({
  busy,
  announceKey,
  loadingKey,
  children,
}: Readonly<{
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
      <div className="ams-result">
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

/**
 * RT-1850: the frame of a Tier-0 Ask panel (extracted from the Shift & Cash panel, RT-1849, with no
 * change to what it renders): the titled section, the form with the panel's own scope part, the
 * chips and the question box, and the live result area holding the panel's outcome.
 */
export function AskFrame<Id extends string, O extends { kind: string }>({
  uid,
  copy,
  scope,
  chips,
  choice,
  onChoice,
  choiceError,
  state,
  onSubmit,
  outcome,
}: Readonly<{
  uid: string;
  copy: FrameCopy;
  scope: ReactNode;
  chips: readonly Chip<Id>[];
  choice: AskChoice<Id> | null;
  onChoice: (choice: AskChoice<Id> | null) => void;
  choiceError: MessageKey | undefined;
  /** The panel's request state; `outcome` renders a finished one. */
  state: { status: "idle" | "loading" } | { status: "done"; outcome: O };
  onSubmit: (event: React.FormEvent) => void;
  outcome: (outcome: O) => ReactNode;
}>): React.JSX.Element {
  const t = useT();
  const titleId = `${uid}-title`;
  const phase = phaseOf(state);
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
      <form className="ams-form" onSubmit={onSubmit} noValidate data-dirty-guard="off">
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

      <AskResult busy={phase === "loading"} announceKey={announce} loadingKey={copy.loading}>
        {state.status === "done" ? outcome(state.outcome) : null}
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
