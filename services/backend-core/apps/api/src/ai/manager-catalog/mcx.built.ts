/**
 * RT-1689 — the evidence a build accumulates before `mcx-pack/1` is assembled, and the small rules
 * every source reader shares: a derived count (N-2) always carries the `derived_count` notice, and an
 * incomplete walk states no count and declines a conclusive reading (`partial_data_not_conclusive`).
 */
import type { ResolvedContext } from "../../context";
import type { McxDecline, McxGap, McxNotice } from "./mcx.constants";
import type { Fact, PackLink, SourceRead } from "./mcx.pack";
import type { McxRunParams } from "./mcx.request";
import type { McxRecordedOutcome } from "./mcx.outcomes";

export interface Built {
  readonly sources: SourceRead[];
  readonly facts: Map<string, Fact>;
  readonly links: PackLink[];
  readonly notices: McxNotice[];
  readonly declined: McxDecline[];
  readonly gaps: McxGap[];
}

/** What a source reader gets: the caller's session tenant and context, the run params and the clock. */
export interface ReadCtx {
  readonly tenantId: string;
  readonly context: ResolvedContext;
  readonly request: McxRunParams;
  readonly built: Built;
  now(): string;
  /** Records an outcome decided by a read and ends the build (`McxRecordedStop`). */
  stop(outcome: McxRecordedOutcome): never;
}

export const putFact = (built: Built, ref: string, fact: Fact): void => void built.facts.set(ref, fact);

/** N-2: a count of the records of a COMPLETELY walked read, made here and never by a template. */
export function putDerivedCount(built: Built, ref: string, count: number): void {
  built.facts.set(ref, { value: count, unit: "count", derived: true });
  built.notices.push("derived_count");
}

/** An incomplete walk: no count is stated, and a conclusive reading is declined. */
export const markPartial = (built: Built): void => void built.declined.push("partial_data_not_conclusive");

export function putLink(built: Built, link: PackLink | null): void {
  if (link !== null && !built.links.some((l) => l.ref === link.ref)) built.links.push(link);
}

/** Counts the values of `keyOf` over the records (N-2 helper; the caller decides completeness). */
export function countBy<T>(records: readonly T[], keyOf: (record: T) => string | null): Map<string, number> {
  const counts = new Map<string, number>();
  for (const record of records) {
    const key = keyOf(record);
    if (key !== null) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}
