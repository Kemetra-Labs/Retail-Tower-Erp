/**
 * RTV-83: the member's own choice to get the morning summary by email. It shows what the server
 * holds: nothing at all when the read is refused or fails, and the switch moves only once saved.
 */
import { canOpenToday } from "@/attention/gates";
import { useOverviewSession } from "@/attention/useOverviewPanels";
import { overviewKey, readResult, usePanelQuery } from "@/attention/usePanelQuery";
import type { Locale } from "@/i18n";
import {
  type BriefingEmailPreference,
  consoleGetMorningBriefingEmail,
  consoleSetMorningBriefingEmail,
} from "@/lib/morning-briefing-queries";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Switch } from "../ui";
import type { TodayCopy } from "./copy";

const preferenceOf = (data: unknown): BriefingEmailPreference | undefined =>
  typeof (data as Partial<BriefingEmailPreference> | undefined)?.enabled === "boolean"
    ? (data as BriefingEmailPreference)
    : undefined;

export function EmailChoice({
  c,
  locale,
}: Readonly<{ c: TodayCopy; locale: Locale }>): React.JSX.Element | null {
  const session = useOverviewSession();
  const qc = useQueryClient();
  const key = overviewKey("today-email-choice", session);
  const state = usePanelQuery({
    key,
    gate: canOpenToday(session.role) ? "run" : "skip",
    read: async () => readResult(await consoleGetMorningBriefingEmail(), preferenceOf),
  });
  const save = useMutation({
    // Turning it on takes the language on screen; turning it off keeps the saved one.
    mutationFn: async (choice: BriefingEmailPreference) => {
      const res = await consoleSetMorningBriefingEmail(
        choice.enabled ? { enabled: false, locale: choice.locale } : { enabled: true, locale },
      );
      const saved = preferenceOf(res.data);
      if (res.status >= 400 || !saved) throw new Error("not saved");
      return saved;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  if (state.status !== "ready") return null;
  return (
    <div className="d-stack">
      <Switch
        label={c.emailSummary}
        checked={state.data.enabled}
        // Not `disabled`: that would drop keyboard focus while saving.
        aria-disabled={save.isPending}
        onChange={() => (save.isPending ? undefined : save.mutate(state.data))}
      />
      <p className="d-muted">
        {c.emailSummaryNote}
        {state.data.sending ? null : ` ${c.emailNotSending}`}
      </p>
      {save.isError ? (
        <p className="d-crit" role="alert">
          {c.emailNotSaved}
        </p>
      ) : null}
    </div>
  );
}
