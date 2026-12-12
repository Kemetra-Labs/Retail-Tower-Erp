/**
 * RT-372 — The details step of the Revoke and Retire flows: the D-Q3 reason
 * picker (the security class set apart as its own group, by structure and
 * wording, not by colour alone) and the operator text fields. Form validation
 * only; what the action would do is the server's to say, on the next step.
 */
import { InlineError } from "@/components/InlineError";
import { type MessageKey, useT } from "@/i18n";
import { OPERATOR_TEXT_MAX } from "./lifecycleLogic";

export interface TextFieldProps {
  id: string;
  label: string;
  help?: string;
  value: string;
  problem?: MessageKey;
  required?: boolean;
  onChange: (value: string) => void;
}

/** A labelled multi-line operator text field with its help and error wired by id. */
export function TextArea({
  id,
  label,
  help,
  value,
  problem,
  required,
  onChange,
}: Readonly<TextFieldProps>): React.JSX.Element {
  const t = useT();
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {help ? (
        <small id={helpId} className="device-quiet">
          {help}
        </small>
      ) : null}
      <textarea
        id={id}
        className="input device-textarea"
        dir="auto"
        rows={3}
        maxLength={OPERATOR_TEXT_MAX}
        value={value}
        required={required}
        aria-invalid={problem ? "true" : undefined}
        aria-describedby={
          [help ? helpId : null, problem ? errorId : null].filter(Boolean).join(" ") || undefined
        }
        onChange={(e) => onChange(e.target.value)}
      />
      <span id={errorId}>
        <InlineError message={problem ? t(problem) : undefined} />
      </span>
    </div>
  );
}
