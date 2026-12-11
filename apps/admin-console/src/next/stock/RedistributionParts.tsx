import { type Locale, type MessageKey, useT } from "@/i18n";
import type { RedistributionProposal } from "@/lib/redistribution-queries";
import { stateKey } from "@/lib/redistributionLogic";
import type { RedistributionOutcome } from "@/lib/redistributionOutcomes";
import type { RedistributionReadError } from "@/lib/useRedistribution";
import { Ic } from "../icons";
import { dateTimeYearLabel } from "../today/format";
import { Pill } from "../ui";
import { Mono } from "./countParts";
import { proposalPill } from "./redistributionPaths";

/** RT-1758 (W5) parts shared by the VNext redistribution list and record page. */

export function ProposalStatePill({ state }: Readonly<{ state: string }>): React.JSX.Element {
  const t = useT();
  return <Pill kind={proposalPill(state)}>{t(stateKey(state))}</Pill>;
}

export function When({ iso, locale }: Readonly<{ iso: string; locale: Locale }>) {
  return (
    <time dateTime={iso} className="d-tnum">
      {dateTimeYearLabel(iso, locale)}
    </time>
  );
}

/** Shortfall before and after, store pairs and lines: the plan's size, as the server computed it. */
export function ObjectiveFacts({
  objective,
}: Readonly<{ objective: RedistributionProposal["objective"] }>): React.JSX.Element {
  const t = useT();
  const facts: ReadonlyArray<readonly [MessageKey, string]> = [
    ["redistribution.objective.before", objective.deficitBefore],
    ["redistribution.objective.after", objective.deficitAfter],
    ["redistribution.objective.pairs", String(objective.storePairs)],
    ["redistribution.objective.lines", String(objective.lines)],
  ];
  return (
    <>
      {facts.map(([key, value]) => (
        <div key={key}>
          <dt>{t(key)}</dt>
          <dd>
            <Mono value={value} />
          </dd>
        </div>
      ))}
    </>
  );
}

const READ_KEYS: Record<RedistributionReadError["kind"], MessageKey> = {
  session: "redistribution.error.session",
  notAvailable: "redistribution.notAvailable",
  generic: "redistribution.error.loadFailed",
};

/**
 * A read that failed: the classic words and the request id. The 404 never says why (feature off,
 * scope or gone); a generic failure offers a retry.
 */
export function ProposalReadError({
  error,
  retry,
  retryLabel,
  notAvailable,
  generic,
}: Readonly<{
  error: RedistributionReadError;
  retry: () => void;
  retryLabel: string;
  notAvailable?: MessageKey;
  generic?: MessageKey;
}>): React.JSX.Element {
  const t = useT();
  const override = { notAvailable, generic, session: undefined }[error.kind];
  return (
    <div className="d-today-readerr" role="alert" data-testid="redistribution-read-error">
      <Ic name="alert" size="sm" />
      <span>
        {t(override ?? READ_KEYS[error.kind])}
        {error.requestId ? (
          <>
            {" "}
            <Mono value={error.requestId} />
          </>
        ) : null}
      </span>
      {error.kind === "generic" ? (
        <button type="button" className="d-btn d-btn--sm" onClick={retry}>
          {retryLabel}
        </button>
      ) : null}
    </div>
  );
}

/**
 * A command that did not go through, in place: the classic message and the request id. An unclear
 * answer (the same button resends the same request) warns; a refusal is critical.
 */
export function ProposalOutcome({
  outcome,
}: Readonly<{ outcome: RedistributionOutcome<unknown> | null }>): React.JSX.Element | null {
  const t = useT();
  if (outcome?.kind !== "failed") return null;
  const tone = outcome.keepKey || outcome.refresh ? "d-linebanner--warn" : "d-count-crit";
  return (
    <div className={`d-linebanner ${tone}`} role="alert" data-testid="redistribution-outcome">
      <Ic name="alert" size="sm" />
      <span className="sp">
        {t(outcome.messageKey)}
        {outcome.requestId ? (
          <>
            {" "}
            <Mono value={outcome.requestId} />
          </>
        ) : null}
      </span>
    </div>
  );
}
