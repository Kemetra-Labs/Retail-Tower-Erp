import { DateTime, type MessageKey, useT } from "@/i18n";
import type { FeatureStatus, FullFeatureModel, FullPanelModel } from "@/lib/ai-plan/aiLogic";
import { STATE_KEY, STATUS_KEY, meterState } from "@/lib/ai-plan/planWords";
import { AI_OPT_OUT_REASON_MAX, type OptOutOutcome, useAiOptOut } from "@/lib/ai-plan/useAiOptOut";
import type { AiPlanRead } from "@/lib/ai-plan/useAiPlan";
import type { PanelFocus } from "../panel/usePanel";
import { Pill, type PillKind } from "../ui";
import { SwitchControl, type SwitchHost } from "./FeatureSheet";
import { type AiPlanCopy, useAiPlanCopy } from "./aiPlanCopy";
import { Line, type ReadIssue, ReadLine, SettingsPanel, useLastRead } from "./parts";
import { type SettingsCopy, useSettingsCopy } from "./settingsCopy";
import type { FeatureSwitch, SwitchAnswer } from "./useFeatureSwitches";
import { type OrgWriteCopy, useOrgWriteCopy } from "./writeCopy";

/**
 * RTV-69 Organization > Features, the AI plan: its state, its start and end, and each Ask with its
 * status, what is left of its monthly allowance and, for the owner, a switch (the opt-out of the
 * AI entitlements contract, RT-662 D-5). The server decides every state and figure.
 *
 * Quiet by default: a shop without a plan, a server without this read (404, 501) and the first load
 * show nothing at all, so the page does not advertise a feature the shop does not have. A read that
 * failed says so. A plan past its end date says it has ended and offers no switch.
 */
const SECTION = "d-org-f-ai";

const ASK_TITLE: Readonly<Record<string, MessageKey>> = {
  "ai.manager_sales.ask_explain": "aiManagerSales.title",
  "ai.manager_shift.ask_explain": "aiManagerShift.title",
  "ai.manager_catalog.ask_explain": "aiManagerCatalog.title",
  "ai.manager_ops.ask_explain": "aiManagerOps.title",
};
const STOCK_ASK = "ai.manager_stock.ask_explain";

const askPanel = (featureId: string): string => `feature:ai:${featureId}`;
const openerId = (featureId: string): string => `${SECTION}-${featureId}-switch`;

/**
 * Every Ask that can have a sheet: the known ones, so a linked sheet is recognised before the plan
 * has loaded, and any other the plan names.
 */
function askIds(model: FullPanelModel | undefined): string[] {
  const read = model?.features.map((f) => f.featureId) ?? [];
  return [...new Set([...Object.keys(ASK_TITLE), STOCK_ASK, ...read])];
}

/** The sheets of the AI plan and where each returns focus. */
export function aiPanelFocus(read: AiPlanRead): PanelFocus {
  return Object.fromEntries(
    askIds(modelOf(read)).map((id) => [
      askPanel(id),
      { opener: openerId(id), fallback: `${SECTION}-h` },
    ]),
  );
}

function modelOf(read: AiPlanRead): FullPanelModel | undefined {
  const result = read.result;
  return result?.kind === "ok" && result.model.kind === "full" ? result.model : undefined;
}

/** What the read has to say when it is not a plan; a missing route or role is not worth a line. */
function issueOf(read: AiPlanRead, shown: boolean): ReadIssue | null {
  const result = read.result;
  if (result?.kind !== "error") return null;
  if (result.status === 404 || result.status === 501) return shown ? { kind: "unavailable" } : null;
  return { kind: "error", status: result.status, requestId: result.requestId };
}

const PILL: Readonly<Record<FeatureStatus, PillKind>> = {
  available: "ok",
  notInPlan: "unknown",
  trialEnded: "unknown",
  readOnly: "warn",
  switchedOff: "unknown",
  temporarilyUnavailable: "warn",
};

function answerOf(
  o: OptOutOutcome,
  saved: string,
  { c, w, s }: Readonly<{ c: AiPlanCopy; w: OrgWriteCopy; s: SettingsCopy }>,
): SwitchAnswer {
  if (o.kind === "saved") return { kind: "saved", note: saved };
  if (o.kind === "unread") return { kind: "refused", text: w.rereadFailed };
  if (o.kind === "unknown") return { kind: "unknown", text: w.unknown, requestId: o.requestId };
  const text: Record<typeof o.why, string> = {
    changed: w.conflict,
    notInPlan: c.notInPlan,
    forbidden: c.forbidden,
    unavailable: c.unavailable,
    sessionExpired: s.sessionExpired,
    inProgress: c.inProgress,
    rateLimited: w.publishRateLimited,
    rejected: c.rejected(o.status),
  };
  return { kind: "refused", text: text[o.why], code: o.code, requestId: o.requestId };
}

function useAskSwitch(tenantId: string, featureId: string, name: string): FeatureSwitch {
  const copies = { c: useAiPlanCopy(), w: useOrgWriteCopy(), s: useSettingsCopy() };
  const optOut = useAiOptOut(tenantId, featureId);
  return {
    queryKey: optOut.queryKey,
    send: async (on, reason) => {
      const saved = on ? copies.c.savedOn(name) : copies.c.savedOff(name);
      return answerOf(await optOut.submit(!on, reason ?? ""), saved, copies);
    },
  };
}

function Ask({
  tenantId,
  ask,
  ended,
  host,
  read,
}: Readonly<{
  tenantId: string;
  ask: FullFeatureModel;
  ended: boolean;
  host: SwitchHost;
  read: AiPlanRead;
}>) {
  const t = useT();
  const c = useAiPlanCopy();
  const w = useOrgWriteCopy();
  const key = Object.hasOwn(ASK_TITLE, ask.featureId) ? ASK_TITLE[ask.featureId] : undefined;
  const known = ask.featureId === STOCK_ASK ? c.stockAsk : key && t(key);
  const name = known ?? ask.featureId;
  const sw = useAskSwitch(tenantId, ask.featureId, name);
  return (
    <li className="d-org-ask">
      <div className="d-org-askhead">
        <h4 className="d-org-askname">
          {known ?? (
            <bdi dir="ltr" className="d-mono">
              {ask.featureId}
            </bdi>
          )}
        </h4>
        <Pill kind={PILL[ask.status]}>{t(STATUS_KEY[ask.status])}</Pill>
      </div>
      {ask.meters.map((m) => (
        <p key={`${m.meter}:${m.window}:${m.storeRef}`} className="d-org-sub">
          {meterState(m, { t, time: <DateTime value={m.resetsAt} /> })}
        </p>
      ))}
      {ask.optedOut && ask.optedOutAt ? (
        <p className="d-org-sub">
          {t.rich("aiPlan.optOut.since", { date: <DateTime value={ask.optedOutAt} /> })}
        </p>
      ) : null}
      <SwitchControl
        host={host}
        panel={askPanel(ask.featureId)}
        openerId={openerId(ask.featureId)}
        title={name}
        enabled={!ask.optedOut}
        readFailed={read.result?.kind === "error"}
        reread={() => void read.refetch()}
        label={(on) => (on ? c.turnOn(name) : c.turnOff(name))}
        body={(on) => (on ? c.onBody(name) : c.offBody(name))}
        unmet={null}
        reason={{
          always: true,
          max: AI_OPT_OUT_REASON_MAX,
          label: c.reason,
          hint: w.reasonHint(AI_OPT_OUT_REASON_MAX),
          error: c.reasonError,
        }}
        sw={sw}
        // Switching on is refused beyond the plan, and an ended plan answers nothing either way.
        opener={ask.entitled && !ended}
      />
    </li>
  );
}

function PlanFacts({ model }: Readonly<{ model: FullPanelModel }>) {
  const t = useT();
  const s = useSettingsCopy();
  const c = useAiPlanCopy();
  const running = model.state === "active" || model.state === "trial";
  const until = model.effectiveUntil;
  return (
    <>
      <dl className="d-org-kvs">
        <Line label={s.state}>
          <Pill kind={model.ended || !running ? "unknown" : "ok"}>
            {model.ended ? c.ended : t(STATE_KEY[model.state])}
          </Pill>
        </Line>
        {model.effectiveFrom ? (
          <Line label={c.startsOn}>
            <DateTime value={model.effectiveFrom} />
          </Line>
        ) : null}
        <Line label={c.endsOn}>{until ? <DateTime value={until} /> : c.noEnd}</Line>
      </dl>
      {model.ended ? <p>{c.endedNote}</p> : null}
      {running && !model.ended && until ? <p className="d-muted">{c.endNote}</p> : null}
    </>
  );
}

export function AiPlan({
  tenantId,
  owner,
  read,
  host,
}: Readonly<{ tenantId: string; owner: boolean; read: AiPlanRead; host: SwitchHost }>) {
  const s = useSettingsCopy();
  const c = useAiPlanCopy();
  // An open sheet keeps the last good plan when a re-read fails (and says it could not be read).
  const model = useLastRead(modelOf(read));
  const plan = model && model.state !== "none" ? model : undefined;
  const issue = issueOf(read, plan !== undefined);
  if (!plan && !issue) return null;
  const switches = plan && !plan.ended && plan.features.some((f) => f.entitled);
  return (
    <SettingsPanel id={SECTION} title={c.title}>
      {issue ? (
        <ReadLine s={s} section={c.title} issue={issue} onRetry={() => void read.refetch()} />
      ) : null}
      {plan ? (
        <>
          <PlanFacts model={plan} />
          <h3 className="d-org-h3">{c.asksTitle}</h3>
          <ul className="d-org-asks">
            {plan.features.map((ask) => (
              <Ask
                key={ask.featureId}
                tenantId={tenantId}
                ask={ask}
                ended={plan.ended}
                host={host}
                read={read}
              />
            ))}
          </ul>
          {switches && !owner ? <p className="d-muted">{c.ownerSwitches}</p> : null}
        </>
      ) : null}
    </SettingsPanel>
  );
}
