import { type MessageKey, useT } from "@/i18n";
import { type DailyRange, type RangeErrors, validateRange } from "@/sales-core/dailyLogic";
import { PRESET_IDS, type PresetId, activePreset, presetRange } from "@/sales-core/storeLogic";
import { useEffect, useState } from "react";
import { DateRangeEcho } from "../DateEcho";
import { Field, TextInput } from "../ui";
import type { InsightsCopy } from "./copy";

/**
 * RT-1781 the period of an Insights report (RT-1748 plan 3.2, D4): the three presets of the classic
 * by-store report (`sales-core/storeLogic`, each N days including today) and a custom from/to
 * pair. The URL holds the applied period (classic names `from`, `to`). The contract's range rule is
 * checked before anything is read, and a server 400 lands at the To field (`serverError`). A report
 * with another range rule (RT-1835 lost demand: 92 days) passes its own `validate` and `note`.
 */
function presetLabel(c: InsightsCopy, preset: PresetId): string {
  return { last7: c.last7, last10: c.last10, month: c.thisMonth }[preset];
}

export function RangeFilter({
  c,
  range,
  today,
  serverError,
  onApply,
  validate = validateRange,
  note = c.rangeNote,
}: Readonly<{
  c: InsightsCopy;
  range: DailyRange;
  today: string;
  serverError?: MessageKey;
  onApply: (range: DailyRange) => void;
  /** The report's range rule; the sales summary's 31 days by default. */
  validate?: (range: DailyRange) => RangeErrors;
  /** The hint under To that states the rule. */
  note?: string;
}>): React.JSX.Element {
  const t = useT();
  const [draft, setDraft] = useState(range);
  const [errors, setErrors] = useState<RangeErrors>({});
  // A new applied period (a preset, Back, or a link) resets the draft to it.
  const { from, to } = range;
  useEffect(() => {
    setDraft({ from, to });
    // A period from the URL is checked as it lands: an invalid one shows here and is never read.
    setErrors(validate({ from, to }));
  }, [from, to, validate]);
  const active = activePreset(range, today);
  const toError = errors.to ?? (errors.from ? undefined : serverError);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const found = validate(draft);
    setErrors(found);
    if (Object.keys(found).length === 0) onApply(draft);
  };
  return (
    <form
      className="d-panel d-ins-range"
      aria-label={c.filters}
      onSubmit={submit}
      noValidate
      // The period writes the URL; it is not unsaved work for the shell's leave guard.
      data-dirty-guard="off"
    >
      <fieldset className="d-ins-presets">
        <legend className="d-muted">{c.period}</legend>
        {PRESET_IDS.map((p) => (
          <button
            key={p}
            type="button"
            className="d-chip"
            data-on={active === p ? "" : undefined}
            aria-pressed={active === p}
            onClick={() => {
              // The same period again still clears a rejected draft (the URL does not change).
              setDraft(presetRange(p, today));
              setErrors({});
              onApply(presetRange(p, today));
            }}
          >
            {presetLabel(c, p)}
          </button>
        ))}
        <p className="d-muted d-ins-zone">{c.zoneNote}</p>
      </fieldset>
      <div className="d-ins-dates">
        <Field label={c.from} error={errors.from ? t(errors.from) : undefined}>
          {({ id, describedBy, invalid }) => (
            <TextInput
              id={id}
              type="date"
              value={draft.from}
              invalid={invalid}
              aria-describedby={describedBy}
              onChange={(e) => setDraft({ ...draft, from: e.target.value })}
            />
          )}
        </Field>
        <Field label={c.to} hint={note} error={toError ? t(toError) : undefined}>
          {({ id, describedBy, invalid }) => (
            <TextInput
              id={id}
              type="date"
              value={draft.to}
              invalid={invalid}
              aria-describedby={describedBy}
              onChange={(e) => setDraft({ ...draft, to: e.target.value })}
            />
          )}
        </Field>
        <button type="submit" className="d-btn">
          {c.apply}
        </button>
      </div>
      <DateRangeEcho from={draft.from} to={draft.to} fromLabel={c.from} toLabel={c.to} />
    </form>
  );
}
