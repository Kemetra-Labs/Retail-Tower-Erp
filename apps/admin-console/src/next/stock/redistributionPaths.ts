import type { PillKind } from "../ui";

/**
 * RT-1758 (W5) Stock > Redistribution in VNext: routes, the panel name and the state pill. Access
 * mirrors classic (`canUseRedistribution`): owner or tenant_admin whose store access covers every
 * store; the API stays the authority and answers its non-disclosing 404 otherwise.
 */

export const REDISTRIBUTION_REJECT_PANEL = "redistribution-reject";

export function redistributionPath(proposalId?: string): string {
  return proposalId ? `/next/stock/redistribution/${proposalId}` : "/next/stock/redistribution";
}

const PILLS: Readonly<Record<string, PillKind>> = {
  open: "warn",
  reviewed: "warn",
  partially_accepted: "warn",
  accepted: "ok",
  rejected: "info",
  expired: "info",
  superseded: "info",
};

/** Waiting on a decision warns, accepted succeeds, the ended ones stay quiet, unknown is critical. */
export function proposalPill(state: string): PillKind {
  return Object.hasOwn(PILLS, state) ? (PILLS[state] as PillKind) : "crit";
}
