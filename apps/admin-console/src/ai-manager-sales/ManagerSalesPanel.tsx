/**
 * RT-1541 (W8 P-08): the Manager Sales Ask/Explain panel (RT-1526 §5).
 *
 * A read-only, deterministic question box over the caller's own received sales. The controls
 * (stores, business dates, currency) are the ONLY source of scope; the chips and the optional
 * question only select one of the catalogue templates (T-01..T-10, T-12). The server answers with
 * a typed `answer`, `refusal` or `unavailable`, or an HTTP error; each has its own state.
 *
 * Accessibility: the result lands in a polite live region; focus stays where the person was (the
 * Ask button is never natively disabled, a busy Ask only ignores activation); the refusal reason
 * is persistent text; the answer's figures are a semantic table; RTL by logical properties.
 * Nothing is logged, and no question or figure is stored.
 */
import { FilterField as Field } from "@/components/FilterBar";
import { AskFrame, type FrameCopy, StoreChecklist } from "@/components/ai-answer/AskParts";
import { type MessageKey, useT } from "@/i18n";
import { defaultRange } from "@/sales-core/dailyLogic";
import { useId, useState } from "react";
import { OutcomeView } from "./OutcomeView";
import { MANAGER_SALES_FEATURE_ID } from "./managerSalesAccess";
import {
  type AskChoice,
  type AskControls,
  type ControlErrors,
  DEFAULT_CURRENCY,
  SALES_NEXT,
  type StoreOption,
  TEMPLATE_CHIPS,
  buildExplainRequest,
  followUpControls,
  validateAsk,
} from "./managerSalesLogic";
import { useManagerSalesAsk } from "./useManagerSalesAsk";
import "@/components/ai-answer/ai-answer.css";

export interface ManagerSalesPanelProps {
  /** The stores the caller may pick from (already narrowed to their scope by the mount). */
  stores: readonly StoreOption[];
  /** `all` store access: an "all stores" request may send the empty list (X-3 otherwise). */
  tenantWide: boolean;
  /** owner | tenant_admin | store_manager: only picks the copy of an entitlement-denied state. */
  role: string;
}

interface FieldsProps {
  uid: string;
  errors: ControlErrors;
}

interface ScopeProps extends FieldsProps {
  controls: AskControls;
  set: (patch: Partial<AskControls>) => void;
  stores: readonly StoreOption[];
}

function StoreFields({
  controls,
  set,
  stores,
  uid,
  errors,
}: Readonly<ScopeProps>): React.JSX.Element {
  const t = useT();
  return (
    <fieldset
      className="ams-stores"
      aria-describedby={errors.stores ? `${uid}-stores-err` : undefined}
    >
      <legend className="ams-label">{t("aiManagerSales.stores.legend")}</legend>
      <label className="ams-check">
        <input
          type="checkbox"
          checked={controls.allStores}
          onChange={(e) => set({ allStores: e.target.checked })}
        />
        {t("aiManagerSales.stores.all")}
      </label>
      {controls.allStores ? null : (
        <StoreChecklist
          stores={stores}
          picked={controls.pickedStoreIds}
          onChange={(next) => set({ pickedStoreIds: next })}
        />
      )}
      {errors.stores ? (
        <p id={`${uid}-stores-err`} className="ams-field-error">
          {t(errors.stores)}
        </p>
      ) : null}
    </fieldset>
  );
}

function ScopeFields({
  controls,
  set,
  stores,
  uid,
  errors,
}: Readonly<ScopeProps>): React.JSX.Element {
  const t = useT();
  const msg = (key: MessageKey | undefined) => (key ? t(key) : undefined);
  return (
    <fieldset className="ams-fieldset">
      <legend className="ams-legend">{t("aiManagerSales.controls.label")}</legend>
      <StoreFields controls={controls} set={set} stores={stores} uid={uid} errors={errors} />
      <div className="ams-row">
        <Field id={`${uid}-from`} label={t("sales.filter.from")} error={msg(errors.from)}>
          <input
            id={`${uid}-from`}
            type="date"
            className="input"
            value={controls.from}
            aria-invalid={errors.from ? true : undefined}
            onChange={(e) => set({ from: e.target.value })}
          />
        </Field>
        <Field id={`${uid}-to`} label={t("sales.filter.to")} error={msg(errors.to)}>
          <input
            id={`${uid}-to`}
            type="date"
            className="input"
            value={controls.to}
            aria-invalid={errors.to ? true : undefined}
            aria-describedby={`${uid}-range-note`}
            onChange={(e) => set({ to: e.target.value })}
          />
        </Field>
        <Field
          id={`${uid}-currency`}
          label={t("aiManagerSales.currency.label")}
          error={msg(errors.currency)}
        >
          <input
            id={`${uid}-currency`}
            type="text"
            dir="ltr"
            className="input ams-currency"
            maxLength={3}
            autoComplete="off"
            value={controls.currency}
            aria-invalid={errors.currency ? true : undefined}
            onChange={(e) => set({ currency: e.target.value.toUpperCase() })}
          />
        </Field>
      </div>
      <p id={`${uid}-range-note`} className="ams-note">
        {t("aiManagerSales.range.note")}
      </p>
    </fieldset>
  );
}

const FRAME_COPY: FrameCopy = {
  title: "aiManagerSales.title",
  sub: "aiManagerSales.sub",
  chipsLegend: "aiManagerSales.chips.legend",
  question: {
    label: "aiManagerSales.question.label",
    hint: "aiManagerSales.question.hint",
    ask: "aiManagerSales.ask",
  },
  loading: "aiManagerSales.loading",
  announceAnswer: "aiManagerSales.announce.answer",
  announceNoAnswer: "aiManagerSales.announce.noAnswer",
};

export function ManagerSalesPanel({
  stores,
  tenantWide,
  role,
}: Readonly<ManagerSalesPanelProps>): React.JSX.Element {
  const t = useT();
  const uid = useId();
  const initial = defaultRange(stores.map((s) => s.timezone ?? "UTC"));
  const [controls, setControls] = useState<AskControls>({
    allStores: true,
    pickedStoreIds: [],
    from: initial.from,
    to: initial.to,
    currency: DEFAULT_CURRENCY,
    locale: t.locale,
  });
  const [choice, setChoice] = useState<AskChoice | null>(null);
  const [errors, setErrors] = useState<ControlErrors>({});
  const { state, ask, retry, sentQuestion } = useManagerSalesAsk();
  const set = (patch: Partial<AskControls>) => setControls((c) => ({ ...c, ...patch }));

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (state.status === "loading") return;
    const current = { ...controls, locale: t.locale };
    const found = validateAsk(current, choice, stores);
    setErrors(found);
    if (Object.keys(found).length > 0 || choice === null) return;
    ask(buildExplainRequest(current, choice, tenantWide, stores));
  };

  return (
    <AskFrame
      uid={uid}
      featureId={MANAGER_SALES_FEATURE_ID}
      copy={FRAME_COPY}
      scope={
        <ScopeFields controls={controls} set={set} stores={stores} uid={uid} errors={errors} />
      }
      chips={TEMPLATE_CHIPS}
      choice={choice}
      onChoice={setChoice}
      choiceError={errors.choice}
      next={SALES_NEXT}
      follow={(words) => {
        const patch = followUpControls(words, controls, stores);
        return patch && { move: () => set(patch), ask: words.last };
      }}
      state={state}
      sentQuestion={sentQuestion}
      onSubmit={submit}
      outcome={(outcome) => (
        <OutcomeView outcome={outcome} role={role} stores={stores} onRetry={retry} />
      )}
    />
  );
}
