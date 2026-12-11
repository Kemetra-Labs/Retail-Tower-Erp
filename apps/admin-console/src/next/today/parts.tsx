import type { ReactNode } from "react";
import { Ic } from "../icons";
import { Skeleton } from "../ui";
import type { TodayCopy } from "./copy";
import { fmtAmount } from "./format";
import type { Tier } from "./queue";

/** Small shared parts of the Today workspace. Presentational only. */

const TIER_ICON = { crit: "stop", warn: "alert", info: "info" } as const;

export function Sev({
  tier,
  small,
  soft,
}: Readonly<{ tier: Tier; small?: boolean; soft?: boolean }>): React.JSX.Element {
  const cls = ["d-sev", `d-sev--${tier}`, small ? "d-sev--sm" : "", soft ? "d-sev--soft" : ""];
  return (
    <span className={cls.filter(Boolean).join(" ")} aria-hidden="true">
      <Ic name={TIER_ICON[tier]} />
    </span>
  );
}

export function Money({
  value,
  code,
  c,
  decimals = 0,
}: Readonly<{ value: string; code: string; c: TodayCopy; decimals?: number }>): React.JSX.Element {
  return (
    // RT-1803: amount then code, as one LTR unit, so the code never swaps sides in Arabic.
    <span className="d-num">
      {fmtAmount(value, decimals)}
      <span className="d-cur"> {c.currency(code)}</span>
    </span>
  );
}

/** A panel read that could not be made: the words, the request id and a retry, never a zero. */
export function ReadError({
  c,
  requestId,
  retry,
}: Readonly<{ c: TodayCopy; requestId?: string; retry: () => void }>): React.JSX.Element {
  return (
    <div className="d-today-readerr" role="alert">
      <Ic name="alert" size="sm" />
      <span>
        {c.couldNot}.
        {requestId ? (
          <>
            {" "}
            {c.requestId}: <bdi className="d-mono">{requestId}</bdi>
          </>
        ) : null}
      </span>
      <button type="button" className="d-btn d-btn--sm" onClick={retry}>
        {c.retry}
      </button>
    </div>
  );
}

export function PanelSkeleton({
  height,
  label,
}: Readonly<{ height: number; label: string }>): React.JSX.Element {
  return (
    <div className="d-today-skel" aria-busy="true" aria-label={label}>
      <Skeleton style={{ display: "block", inlineSize: "100%", blockSize: height }} />
    </div>
  );
}

export function Panel({
  id,
  title,
  aside,
  children,
}: Readonly<{
  id: string;
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}>): React.JSX.Element {
  return (
    <section className="d-panel" aria-labelledby={id}>
      <div className="d-panel__h">
        <h2 id={id}>{title}</h2>
        {aside ? <span className="m">{aside}</span> : null}
      </div>
      {children}
    </section>
  );
}
