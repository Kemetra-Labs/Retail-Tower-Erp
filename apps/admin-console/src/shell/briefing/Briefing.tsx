/**
 * RTV-67: the morning summary on Today, behind a closed line.
 *
 * It asks one fixed question of each Ask the member has, only when the person presses the button:
 * opening Today or the line sends no question. An Ask that did not answer reads "Could not check"
 * with its own retry, never as "nothing wrong"; one that is not switched on, or not for the role, is
 * named as left out.
 *
 * OPTIONAL_DEGRADE, like the Ask panels it is built from: with no Ask available nothing is shown,
 * and a crash stays inside the line it happened in.
 */
import "@/components/ai-answer/ai-answer.css";
import "./briefing.css";
import { BusyButton } from "@/components/BusyButton";
import { AskBoundary } from "@/components/ai-answer/AnswerLists";
import { Retry } from "@/components/ai-answer/OutcomeParts";
import { useAiFeaturesAvailable } from "@/components/ai-answer/useAiFeatureAvailable";
import { useTenantBound } from "@/components/ai-answer/useTenantBound";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { type MessageKey, useT } from "@/i18n";
import { useAskScope } from "@/shift-closes/ask/useAskScope";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import {
  type BriefingScope,
  LINES,
  type LineId,
  type LineQuestion,
  type LineResult,
  questionOf,
} from "./briefingLines";

type Results = Partial<Record<LineId, LineResult>>;
type Line = (typeof LINES)[number] & LineQuestion;

/**
 * One press: the questions go out together, inside ONE check that the session is still on the tenant
 * on screen (a check per question would cancel the others' re-read of the context). When that check
 * fails, or the tenant changed meanwhile, no answer is shown. Presses run one after the other for
 * the same reason: a retry pressed while another part is being checked waits for its turn.
 *
 * Every question counts on a monthly limit, so a part already being checked is never asked twice,
 * and nothing that is still waiting is sent once the panel is gone.
 */
function useBriefing(lines: readonly Line[]) {
  const bound = useTenantBound();
  const [results, setResults] = useState<Results>({});
  const [asking, setAsking] = useState<readonly LineId[]>([]);
  // The state's own copy, so a second press before the first one shows is seen.
  const underWay = useRef<readonly LineId[]>([]);
  const last = useRef<Promise<void>>(Promise.resolve());
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  const mark = (ids: readonly LineId[]) => {
    underWay.current = ids;
    setAsking(ids);
  };
  const run = async (asked: readonly Line[]) => {
    if (!shown.current) return;
    type Found = ReadonlyArray<readonly [LineId, LineResult]>;
    const unread: Found = asked.map((line) => [line.id, "unread"]);
    const read = (): Promise<Found> =>
      Promise.all(asked.map(async (line) => [line.id, (await line.ask?.()) ?? "unread"] as const));
    const found = await bound(read, unread).catch(() => unread);
    setResults((before) => ({ ...before, ...Object.fromEntries(found) }));
    mark(underWay.current.filter((id) => !asked.some((line) => line.id === id)));
  };
  return {
    results,
    busy: asking.length > 0,
    isAsking: (id: LineId) => asking.includes(id),
    ask: (ids: readonly LineId[]) => {
      const asked = lines.filter(
        (line) => ids.includes(line.id) && !underWay.current.includes(line.id),
      );
      if (asked.length === 0) return;
      mark([...underWay.current, ...asked.map((line) => line.id)]);
      last.current = last.current.then(() => run(asked));
    },
    /** An answer that could not be drawn is no answer. */
    cannotShow: (id: LineId) => setResults((before) => ({ ...before, [id]: "unread" })),
  };
}

function statusOf(line: Line, asking: boolean, result: Results[LineId]): MessageKey | null {
  if (line.ask === null) return "briefing.status.notChecked";
  if (asking) return "briefing.status.checking";
  if (result === undefined) return null;
  return result !== "unread" && result.answered
    ? "briefing.status.answered"
    : "briefing.status.couldNotCheck";
}

interface LineProps {
  line: Line;
  asking: boolean;
  result: Results[LineId];
  onRetry: () => void;
  onCrash: () => void;
}

function LineBody({
  line,
  asking,
  result,
  onRetry,
  onCrash,
}: Readonly<LineProps>): React.JSX.Element | null {
  const t = useT();
  if (line.ask === null) return <p className="ams-note">{t("briefing.selectStore")}</p>;
  if (asking || result === undefined) return null;
  if (result === "unread") {
    return (
      <div className="ams-message-stack">
        <p className="ams-note">{t("briefing.unread")}</p>
        <Retry onRetry={onRetry} labelKey="briefing.retry" />
      </div>
    );
  }
  return (
    <AskBoundary crashedKey="briefing.crashed" onCrash={onCrash}>
      {result.view(onRetry)}
    </AskBoundary>
  );
}

function LineItem(props: Readonly<LineProps>): React.JSX.Element {
  const t = useT();
  const heading = useRef<HTMLHeadingElement>(null);
  const { line, asking, result, onRetry } = props;
  // The retry button goes away with the message it stands in: focus stays on this part.
  const retry = () => {
    heading.current?.focus();
    onRetry();
  };
  const status = statusOf(line, asking, result);
  return (
    <li className="brf-line">
      <div className="brf-line__head">
        <h3 ref={heading} tabIndex={-1} className="ams-legend">
          {t(line.titleKey)}
        </h3>
        {status ? <span className="brf-status">{t(status)}</span> : null}
        <Link className="brf-link" to={line.href}>
          {t(`briefing.open.${line.id}`)}
        </Link>
      </div>
      <p className="ams-note">{t(line.questionKey)}</p>
      <LineBody {...props} onRetry={retry} />
    </li>
  );
}

function announceKey(busy: boolean, lines: readonly Line[], results: Results): MessageKey | null {
  if (busy) return "briefing.announce.checking";
  const asked = lines.flatMap((line) => results[line.id] ?? []);
  if (asked.length === 0) return null;
  const answered = asked.filter((r) => r !== "unread" && r.answered).length;
  if (answered === 0) return "briefing.announce.none";
  return answered === asked.length && lines.every((line) => line.ask !== null)
    ? "briefing.announce.ready"
    : "briefing.announce.partial";
}

function BriefingPanel({
  lines,
  leftOut,
}: Readonly<{ lines: readonly Line[]; leftOut: readonly MessageKey[] }>): React.JSX.Element {
  const t = useT();
  const uid = useId();
  const { results, busy, isAsking, ask, cannotShow } = useBriefing(lines);
  const askable = lines.filter((line) => line.ask !== null).map((line) => line.id);
  const announce = announceKey(busy, lines, results);
  return (
    <section className="ams" aria-labelledby={`${uid}-title`}>
      <header className="ams-head">
        <h2 id={`${uid}-title`} className="surface__section-title">
          {t("briefing.title")}
        </h2>
        <p className="content__sub">{t("briefing.sub")}</p>
      </header>
      {askable.length > 0 ? (
        <div className="brf-ask">
          <BusyButton className="btn-primary" busy={busy} onClick={() => ask(askable)}>
            {t(Object.keys(results).length > 0 ? "briefing.checkAgain" : "briefing.check")}
          </BusyButton>
          <p className="ams-note">{t("briefing.cost")}</p>
          <output className="brf-announce" aria-live="polite">
            {announce ? t(announce) : null}
          </output>
        </div>
      ) : null}
      <ul className="brf-lines">
        {lines.map((line) => (
          <LineItem
            key={line.id}
            line={line}
            asking={isAsking(line.id)}
            result={results[line.id]}
            onRetry={() => ask([line.id])}
            onCrash={() => cannotShow(line.id)}
          />
        ))}
      </ul>
      {leftOut.length > 0 ? (
        <div className="ams-note">
          <p>{t("briefing.leftOut")}</p>
          <ul>
            {leftOut.map((key) => (
              <li key={key}>{t(key)}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function Body({
  tenantId,
  role,
  on,
}: Readonly<{ tenantId: string; role: string; on: readonly LineId[] }>): React.JSX.Element | null {
  const t = useT();
  const { context } = useActiveContextValue();
  const asked = useAskScope(tenantId);
  if (!asked) return null;
  const membership = context?.memberships?.find((m) => m.tenant_id === tenantId);
  const scope: BriefingScope = {
    role,
    activeStoreId: context?.active_store?.id ?? null,
    tenantWide: asked.tenantWide,
    grant: membership?.accessible_store_ids ?? [],
    stores: asked.stores,
    locale: t.locale,
  };
  const included = LINES.filter((line) => on.includes(line.id));
  return (
    <BriefingPanel
      // A changed scope drops the answers that belonged to the old one.
      key={`${tenantId}:${scope.activeStoreId}`}
      lines={included.map((line) => ({ ...line, ...questionOf(line.id, scope) }))}
      leftOut={LINES.filter((line) => !on.includes(line.id)).map((line) => line.titleKey)}
    />
  );
}

export function Briefing(): React.JSX.Element | null {
  const t = useT();
  const { context } = useActiveContextValue();
  const tenantId = context?.active_tenant?.id ?? null;
  const forRole = LINES.filter((line) => line.roleOf(context) !== null);
  const features = useAiFeaturesAvailable(tenantId, forRole.length > 0, "briefing-availability");
  const on = forRole.filter((line) => features.includes(line.featureId)).map((line) => line.id);
  if (tenantId === null || on.length === 0) return null;
  return (
    <details className="ams-disclosure">
      <summary>{t("briefing.title")}</summary>
      <AskBoundary crashedKey="briefing.crashed">
        <Body tenantId={tenantId} role={context?.active_role_code ?? ""} on={on} />
      </AskBoundary>
    </details>
  );
}
