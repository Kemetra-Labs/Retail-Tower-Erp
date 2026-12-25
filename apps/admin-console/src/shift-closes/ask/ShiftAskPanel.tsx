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
import { FilterField as Field } from "@/components/FilterBar";
import { AskFrame, type FrameCopy, StoreChecklist } from "@/components/ai-answer/AskParts";
import { AskOutcomeView, type OutcomeCopy } from "@/components/ai-answer/OutcomeParts";
import { type MessageKey, useT } from "@/i18n";
import { useId, useState } from "react";
import { ShiftAnswerView } from "./ShiftAnswerView";
import {
  type DayChoice,
  MANAGER_SHIFT_FEATURE_ID,
  SHIFT_NEXT,
  SHIFT_REFUSAL_COPY,
  type ShiftChoice,
  type ShiftControls,
  type ShiftErrors,
  type ShiftOnPage,
  type ShiftOutcome,
  type StoreOption,
  buildShiftRequest,
  chipsFor,
  followUpShift,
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

/** Every state of one shift question: the answer, or why there is none. */
export function ShiftOutcomeView({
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
  const copy: OutcomeCopy = {
    retry: "aiManagerShift.retry",
    invalid: shift ? "aiManagerShift.error.invalidDetail" : "aiManagerShift.error.invalid",
    denied: "aiManagerShift.denied",
    deniedHint: shift ? "aiManagerShift.deniedHintDetail" : "aiManagerShift.deniedHint",
    session: "aiManagerShift.error.session",
    rateLimited: "aiManagerShift.error.rateLimited",
    rateLimitedHint: "aiManagerShift.error.rateLimitedHint",
    generic: "aiManagerShift.error.generic",
  };
  return (
    <AskOutcomeView
      outcome={outcome}
      copy={copy}
      answer={(answer) => (
        <ShiftAnswerView answer={answer} stores={stores} pageStoreId={shift?.storeId} />
      )}
      refusalKey={(code) => SHIFT_REFUSAL_COPY[code]}
      unavailableView={(code) => shiftUnavailableView(code, role)}
      onRetry={onRetry}
    />
  );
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

const FRAME_COPY: FrameCopy = {
  title: "aiManagerShift.title",
  sub: "aiManagerShift.sub",
  chipsLegend: "aiManagerShift.chips.legend",
  question: {
    label: "aiManagerShift.question.label",
    hint: "aiManagerShift.question.hint",
    ask: "aiManagerShift.ask",
  },
  loading: "aiManagerShift.loading",
  announceAnswer: "aiManagerShift.announce.answer",
  announceNoAnswer: "aiManagerShift.announce.noAnswer",
};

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
  const { state, ask, retry, sentQuestion } = useShiftAsk();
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
    ask(buildShiftRequest(current, choice, shift));
  };
  return (
    <AskFrame
      uid={uid}
      featureId={MANAGER_SHIFT_FEATURE_ID}
      copy={FRAME_COPY}
      scope={
        shift ? (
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
        )
      }
      chips={chips}
      choice={choice}
      onChoice={setChoice}
      choiceError={errors.choice}
      next={SHIFT_NEXT}
      follow={
        shift
          ? undefined
          : (words) => {
              const step = followUpShift(words, controls, stores, tenantWide);
              if (step === null || "hint" in step) return step;
              return { move: () => set(step.patch), ask: step.ask };
            }
      }
      state={state}
      sentQuestion={sentQuestion}
      onSubmit={submit}
      outcome={(outcome) => (
        <ShiftOutcomeView
          outcome={outcome}
          role={role}
          stores={stores}
          shift={shift}
          onRetry={retry}
        />
      )}
    />
  );
}
