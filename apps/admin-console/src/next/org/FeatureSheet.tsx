import { useT } from "@/i18n";
import { REASON_MAX } from "@/stock-core/countLogic";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { DraftRef } from "../panel/draft";
import { FormSheet } from "../panel/formParts";
import { useWriteSheet } from "../sales/writeParts";
import { Field } from "../ui";
import { RereadLine, WriteLine } from "./parts";
import type { FeatureSwitch, SwitchAnswer } from "./useFeatureSwitches";
import { useOrgWriteCopy } from "./writeCopy";

/**
 * RT-1793 (O5) one switch's confirm Sheet (`?panel=feature:<id>`): what the change does, who it
 * applies to, the conditions not met now (while switching on), and for the self-approval exception a
 * reason (1 to 500 characters) when allowing it. The direction is fixed when the sheet opens (a
 * restored draft keeps it), so a re-read never turns "switch on" into "switch off" under the user:
 * once the read shows the switch already in that state, the sheet says so and sends nothing.
 * After any answer but saved, the setting is read again; without an answer, the sheet waits for that
 * read before it offers the switch again. While the read has failed, nothing is sent.
 */
export type FeatureId = "tracked-selling" | "transfers" | "counts" | "self-approval";

export function featurePanel(id: FeatureId): string {
  return `feature:${id}`;
}

interface Values {
  target: boolean;
  reason: string;
}

type Line = Exclude<SwitchAnswer, { kind: "saved" }>;

export function FeatureSheet(
  p: Readonly<{
    id: FeatureId;
    title: string;
    tenantName: string;
    /** The switch as last read. */
    enabled: boolean;
    /** The last read of the setting failed (cached values may still show). */
    readFailed: boolean;
    reread: () => void;
    /** The action's name for a direction ("Switch on stock transfers"). */
    label: (on: boolean) => string;
    /** What the change does, in the classic catalog's words. */
    body: (on: boolean) => string;
    /** The conditions not met now, as the row lists them (shown while switching on). */
    unmet: React.ReactNode;
    /** Allowing needs a reason (the self-approval exception). */
    needsReason: boolean;
    sw: FeatureSwitch;
    draft: DraftRef;
    onClose: () => void;
    onSaved: (note: string) => void;
  }>,
): React.JSX.Element {
  const t = useT();
  const c = useOrgWriteCopy();
  const qc = useQueryClient();
  const panel = featurePanel(p.id);
  const sheet = useWriteSheet<Values>(p.draft, panel);
  const { formId, form, pending } = sheet;
  const [values, setValues] = useState<Values>(
    () => form.restored ?? { target: !p.enabled, reason: "" },
  );
  const [line, setLine] = useState<Line | undefined>();
  const [missing, setMissing] = useState(false);
  const askReason = p.needsReason && values.target;
  const dirty = askReason && values.reason.trim() !== "";
  form.sync(values, dirty);
  const already = !pending && p.enabled === values.target;
  const blocked = already || p.readFailed;

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (sheet.blocked() || blocked) return;
    const reason = values.reason.trim();
    if (askReason && (reason === "" || reason.length > REASON_MAX)) {
      setMissing(true);
      sheet.focusInvalid();
      return; // nothing is sent
    }
    setMissing(false);
    setLine(undefined);
    await sheet.run(
      form,
      async () => {
        const answer = await p.sw.send(values.target, askReason ? reason : undefined);
        if (answer.kind === "saved") {
          form.settle();
          p.onSaved(answer.note);
          return true;
        }
        // Every refusal already reads the setting again (the switch hooks). Without an answer,
        // whether it changed is unknown: wait for that read before the switch is offered again.
        if (answer.kind === "unknown") {
          await qc.refetchQueries({ queryKey: p.sw.queryKey }, { cancelRefetch: false });
        }
        setLine(answer);
        return false;
      },
      () => setLine({ kind: "unknown", text: c.unknown }),
    );
  }

  return (
    <FormSheet
      c={c}
      form={form}
      dirty={dirty}
      busy={pending}
      onClose={p.onClose}
      title={p.title}
      productName={p.tenantName}
      initialFocus={askReason ? "textarea" : "[data-drawer-close]"}
      formId={formId}
      submitLabel={p.label(values.target)}
      submitDisabled={sheet.waiting || blocked}
      submitVariant={values.target ? "primary" : "danger"}
    >
      {line ? <WriteLine text={line.text} code={line.code} requestId={line.requestId} /> : null}
      {p.readFailed ? (
        <RereadLine text={c.rereadFailed} retry={c.retry} onRetry={p.reread} />
      ) : null}
      {already ? <output className="d-org-now">{c.switchAlready}</output> : null}
      <form id={formId} onSubmit={(e) => void onSubmit(e)} noValidate className="d-org-form">
        <div className="d-org-confirm">
          <p>{p.body(values.target)}</p>
          <p className="d-muted">{c.switchRecorded(p.tenantName)}</p>
        </div>
        {values.target && p.unmet ? (
          <div className="d-org-confirm">
            {p.unmet}
            <p className="d-muted">{c.switchUnmet}</p>
          </div>
        ) : null}
        {askReason ? (
          <Field
            label={t("counts.selfSetting.reason")}
            hint={c.reasonHint(REASON_MAX)}
            error={missing ? t("counts.selfSetting.error.reason") : undefined}
            required
          >
            {(f) => (
              <span className="d-input">
                <textarea
                  id={f.id}
                  aria-describedby={f.describedBy}
                  aria-invalid={f.invalid || undefined}
                  aria-required
                  dir="auto"
                  rows={3}
                  maxLength={REASON_MAX}
                  value={values.reason}
                  disabled={pending}
                  onChange={(e) => setValues((v) => ({ ...v, reason: e.target.value }))}
                />
              </span>
            )}
          </Field>
        ) : null}
      </form>
    </FormSheet>
  );
}
