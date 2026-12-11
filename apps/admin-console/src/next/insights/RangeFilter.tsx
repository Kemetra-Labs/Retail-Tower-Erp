import { type MessageKey, useT } from "@/i18n";
import { type DailyRange, type RangeErrors, addDays, validateRange } from "@/sales-core/dailyLogic";
import { useEffect, useState } from "react";
import { Field, TextInput } from "../ui";
import type { InsightsCopy } from "./copy";

/**
 * RT-1781 the period of an Insights report (RT-1748 plan 3.2, D4): three presets and a custom from/to
 * pair. The URL holds the applied period (classic names `from`, `to`). The contract's range rule is
 * checked before anything is read, and a server 400 lands at the To field (`serverError`).
 */
export type Preset = "last7" | "last10" | "month";

/** A preset's period, ending on `today` (the scope's suggested today, see `defaultRange`). */
export function presetRange(preset: Preset, today: string): DailyRange {
  if (preset === "last10") return { from: addDays(today, -9), to: today };
  if (preset === "month") return { from: `${today.slice(0, 8)}01`, to: today };
  return { from: addDays(today, -7), to: today };
}

function presetOf(range: DailyRange, today: string): Preset | null {
  const presets: Preset[] = ["last7", "last10", "month"];
  return (
    presets.find((p) => {
      const r = presetRange(p, today);
      return r.from === range.from && r.to === range.to;
    }) ?? null
  );
}

function presetLabel(c: InsightsCopy, preset: Preset): string {
  return { last7: c.last7, last10: c.last10, month: c.thisMonth }[preset];
}

export function RangeFilter({
  c,
  range,
  today,
  serverError,
  onApply,
}: Readonly<{
  c: InsightsCopy;
  range: DailyRange;
  today: string;
  serverError?: MessageKey;
  onApply: (range: DailyRange) => void;
}>): React.JSX.Element {
  const t = useT();
  const [draft, setDraft] = useState(range);
  const [errors, setErrors] = useState<RangeErrors>({});
  // A new applied period (a preset, Back, or a link) resets the draft to it.
  const { from, to } = range;
  useEffect(() => {
    setDraft({ from, to });
    // A period from the URL is checked as it lands: an invalid one shows here and is never read.
    setErrors(validateRange({ from, to }));
  }, [from, to]);
  const active = presetOf(range, today);
  const toError = errors.to ?? (errors.from ? undefined : serverError);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const found = validateRange(draft);
    setErrors(found);
    if (Object.keys(found).length === 0) onApply(draft);
  };
  return (
    <form className="d-panel d-ins-range" aria-label={c.filters} onSubmit={submit} noValidate>
      <fieldset className="d-ins-presets">
        <legend className="d-muted">{c.period}</legend>
        {(["last7", "last10", "month"] as const).map((p) => (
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
        <Field label={c.to} hint={c.rangeNote} error={toError ? t(toError) : undefined}>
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
    </form>
  );
}
