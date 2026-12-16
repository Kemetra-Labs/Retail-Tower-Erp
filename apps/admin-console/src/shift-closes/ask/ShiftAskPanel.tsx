/**
 * RT-1849 (RT-1831 A5a): the Manager Shift & Cash Ask/Explain panel.
 *
 * A read-only, deterministic question box over the caller's own received shift closes. On the
 * close list the stores and the day are the ONLY source of scope; on a close detail page the scope
 * is that close and its store. The chips and the optional question (Arabic, English or Arabizi)
 * only select one of the catalogue templates. Each server outcome has its own persistent state.
 *
 * Accessibility: the result lands in a polite live region; the Ask button is never natively
 * disabled (a busy Ask only ignores activation); RTL by logical properties. Nothing is logged, and
 * no question or figure is stored.
 */
import { Banner } from "@/components/Banner";
import { BusyButton } from "@/components/BusyButton";
import { FilterField as Field } from "@/components/FilterBar";
import { AskResult, StoreChecklist, TemplateChips } from "@/components/ai-answer/AskParts";
import { Message, Retry } from "@/components/ai-answer/OutcomeParts";
import { type MessageKey, useT } from "@/i18n";
import type { ManagerShiftExplainRequest } from "@/lib/ai-manager-shift-queries";
import { useId, useRef, useState } from "react";
import { ShiftAnswerView } from "./ShiftAnswerView";
import {
  type DayChoice,
  QUESTION_MAX,
  SHIFT_REFUSAL_COPY,
  type ShiftChoice,
  type ShiftControls,
  type ShiftErrors,
  type ShiftOnPage,
  type ShiftOutcome,
  type StoreOption,
  buildShiftRequest,
  chipsFor,
  openShiftsAllowed,
  shiftUnavailableView,
  validateShiftAsk,
} from "./shiftAskLogic";
import { useShiftAsk } from "./useShiftAsk";

export interface ShiftAskPanelProps {
  /** The stores the caller may pick from (already narrowed to their scope by the mount). */
  stores: readonly StoreOption[];
  /** `all` store access. */
  tenantWide: boolean;
  /** owner | tenant_admin | store_manager. */
  role: string;
  /** The close of a detail page; null on the list. */
  shift: ShiftOnPage | null;
}

function Outcome({
  outcome,
  role,
  stores,
  shift,
  onRetry,
}: Readonly<{
  outcome: ShiftOutcome;
  shift: ShiftOnPage | null;
  role: string;
  stores: readonly StoreOption[];
  onRetry: () => void;
}>): React.JSX.Element {
  const t = useT();
  const retry = <Retry onRetry={onRetry} labelKey="aiManagerShift.retry" />;
  switch (outcome.kind) {
    case "answer":
      return (
        <ShiftAnswerView answer={outcome.answer} stores={stores} pageStoreId={shift?.storeId} />
      );
    case "refusal":
      return <Message messageKey={SHIFT_REFUSAL_COPY[outcome.code]} />;
    case "unavailable": {
      const view = shiftUnavailableView(outcome.code, role);
      return view.retry ? (
        <Banner variant="danger" message={t(view.messageKey)} action={retry} />
      ) : (
        <Message messageKey={view.messageKey} />
      );
    }
    case "invalid":
      return (
        <Banner
          variant="warning"
          message={t(shift ? "aiManagerShift.error.invalidDetail" : "aiManagerShift.error.invalid")}
          requestId={outcome.requestId}
        />
      );
    case "denied":
      return (
        <Message
          messageKey="aiManagerShift.denied"
          hintKey={shift ? "aiManagerShift.deniedHintDetail" : "aiManagerShift.deniedHint"}
        />
      );
    case "session":
      return <Message messageKey="aiManagerShift.error.session" tone="warning" />;
    case "rate-limited":
      return (
        <div className="ams-message-stack">
          <Message
            messageKey="aiManagerShift.error.rateLimited"
            hintKey="aiManagerShift.error.rateLimitedHint"
            tone="warning"
          />
          {retry}
        </div>
      );
    default:
      return (
        <Banner
          variant="danger"
          message={t("aiManagerShift.error.generic")}
          requestId={outcome.requestId}
          action={retry}
        />
      );
  }
}

const DAYS: readonly [DayChoice, MessageKey][] = [
  ["today", "aiManagerShift.day.today"],
  ["yesterday", "aiManagerShift.day.yesterday"],
  ["date", "aiManagerShift.day.date"],
];

function ListScope({
  controls,
  set,
  stores,
  errors,
  uid,
  openAllowed,
}: Readonly<{
  controls: ShiftControls;
  set: (patch: Partial<ShiftControls>) => void;
  stores: readonly StoreOption[];
  errors: ShiftErrors;
  uid: string;
  openAllowed: boolean;
}>): React.JSX.Element {
  const t = useT();
  return (
    <fieldset className="ams-fieldset">
      <legend className="ams-legend">{t("aiManagerShift.controls.label")}</legend>
      <fieldset
        className="ams-stores"
        aria-describedby={errors.stores ? `${uid}-stores-err` : undefined}
      >
        <legend className="ams-label">{t("aiManagerShift.stores.legend")}</legend>
        <StoreChecklist
          stores={stores}
          picked={controls.pickedStoreIds}
          onChange={(next) => set({ pickedStoreIds: next })}
        />
        {errors.stores ? (
          <p id={`${uid}-stores-err`} className="ams-field-error">
            {t(errors.stores)}
          </p>
        ) : null}
      </fieldset>
      <fieldset className="ams-stores">
        <legend className="ams-label">{t("aiManagerShift.day.legend")}</legend>
        <div className="ams-row">
          {DAYS.map(([day, key]) => (
            <label key={day} className="ams-check">
              <input
                type="radio"
                name={`${uid}-day`}
                checked={controls.day === day}
                onChange={() => set({ day })}
              />
              {t(key)}
            </label>
          ))}
        </div>
        {controls.day === "date" ? (
          <Field
            id={`${uid}-date`}
            label={t("aiManagerShift.day.dateLabel")}
            error={errors.date ? t(errors.date) : undefined}
          >
            <input
              id={`${uid}-date`}
              type="date"
              className="input"
              value={controls.date}
              aria-invalid={errors.date ? true : undefined}
              onChange={(e) => set({ date: e.target.value })}
            />
          </Field>
        ) : null}
      </fieldset>
      <p className="ams-note">
        {t("aiManagerShift.scope.note")}
        {openAllowed ? ` ${t("aiManagerShift.scope.openNote")}` : null}
      </p>
    </fieldset>
  );
}

export function ShiftAskPanel({
  stores,
  tenantWide,
  role,
  shift,
}: Readonly<ShiftAskPanelProps>): React.JSX.Element {
  const t = useT();
  const uid = useId();
  const [controls, setControls] = useState<ShiftControls>({
    pickedStoreIds: stores.length === 1 ? [stores[0].id] : [],
    day: "today",
    date: "",
    locale: t.locale,
  });
  const [choice, setChoice] = useState<ShiftChoice | null>(null);
  const [errors, setErrors] = useState<ShiftErrors>({});
  const { state, ask } = useShiftAsk();
  const last = useRef<ManagerShiftExplainRequest | null>(null);
  const busy = state.status === "loading";
  const openAllowed = openShiftsAllowed(role, tenantWide);
  const chips = chipsFor(shift, openAllowed);
  const set = (patch: Partial<ShiftControls>) => setControls((c) => ({ ...c, ...patch }));

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const current = { ...controls, locale: t.locale };
    const found = validateShiftAsk(current, choice, shift, tenantWide);
    setErrors(found);
    if (Object.keys(found).length > 0 || choice === null) return;
    last.current = buildShiftRequest(current, choice, shift);
    ask(last.current);
  };
  const retry = () => {
    if (last.current) ask(last.current);
  };
  const titleId = `${uid}-title`;
  let announce: MessageKey | null = null;
  if (busy) announce = "aiManagerShift.loading";
  else if (state.status === "done")
    announce =
      state.outcome.kind === "answer"
        ? "aiManagerShift.announce.answer"
        : "aiManagerShift.announce.noAnswer";

  return (
    <section className="ams" aria-labelledby={titleId}>
      <header className="ams-head">
        <h2 id={titleId} className="surface__section-title">
          {t("aiManagerShift.title")}
        </h2>
        <p className="content__sub">{t("aiManagerShift.sub")}</p>
      </header>

      <form className="ams-form" onSubmit={submit} noValidate>
        {shift ? (
          <p className="ams-note">{t("aiManagerShift.detail.note")}</p>
        ) : (
          <ListScope
            controls={controls}
            set={set}
            stores={stores}
            errors={errors}
            uid={uid}
            openAllowed={openAllowed}
          />
        )}
        <fieldset className="ams-fieldset">
          <legend className="ams-legend">{t("aiManagerShift.chips.legend")}</legend>
          <TemplateChips
            chips={chips}
            chosen={choice?.kind === "template" ? choice.templateId : null}
            onChoose={(id) => setChoice(id === null ? null : { kind: "template", templateId: id })}
          />
          <Field
            id={`${uid}-q`}
            label={t("aiManagerShift.question.label")}
            error={errors.choice ? t(errors.choice) : undefined}
          >
            <input
              id={`${uid}-q`}
              type="text"
              className="input"
              maxLength={QUESTION_MAX}
              autoComplete="off"
              value={choice?.kind === "question" ? choice.question : ""}
              aria-describedby={`${uid}-q-hint`}
              aria-invalid={errors.choice ? true : undefined}
              onChange={(e) =>
                setChoice(
                  e.target.value === "" ? null : { kind: "question", question: e.target.value },
                )
              }
            />
            <p id={`${uid}-q-hint`} className="ams-note">
              {t("aiManagerShift.question.hint")}
            </p>
          </Field>
          <div className="ams-actions">
            <BusyButton type="submit" className="btn-primary" busy={busy}>
              {t("aiManagerShift.ask")}
            </BusyButton>
          </div>
        </fieldset>
      </form>

      <AskResult busy={busy} announceKey={announce} loadingKey="aiManagerShift.loading">
        {state.status === "done" ? (
          <Outcome
            outcome={state.outcome}
            role={role}
            stores={stores}
            shift={shift}
            onRetry={retry}
          />
        ) : null}
      </AskResult>
    </section>
  );
}
