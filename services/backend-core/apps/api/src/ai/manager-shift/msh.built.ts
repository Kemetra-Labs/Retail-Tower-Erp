/**
 * RT-1696 — the evidence a build accumulates before `msh-pack/1` is assembled, and what a source
 * reader gets. A reader copies allowlisted fields as returned; it never counts rows, sums amounts or
 * compares a variance with a limit (amendment §6).
 */
import type { Tier0ReadCtx } from "../tier0/evidence";
import type { MshDecline, MshGap, MshNotice } from "./msh.constants";
import type { MshRecordedOutcome } from "./msh.outcomes";
import type { Fact, SourceRead } from "./msh.pack";
import type { MshRunParams } from "./msh.request";

export interface Built {
  readonly sources: SourceRead[];
  readonly facts: Map<string, Fact>;
  readonly notices: MshNotice[];
  readonly declined: MshDecline[];
  readonly gaps: MshGap[];
}

/** What a source reader gets: the caller's session tenant and context, the run params, the clock and `stop`. */
export type ReadCtx = Tier0ReadCtx<MshRunParams, Built, MshRecordedOutcome>;

export const putFact = (built: Built, ref: string, fact: Fact): void => void built.facts.set(ref, fact);

/** A list that was cut (another page, or more rows than an answer lists): no conclusive reading. */
export function markTruncated(built: Built): void {
  built.notices.push("truncated_list");
  built.declined.push("partial_data_not_conclusive");
}
