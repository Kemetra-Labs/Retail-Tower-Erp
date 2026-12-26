/**
 * RTV-21 — the evidence a cutover records (spec 044 §5.4, §6.3 step 1): ids and links, never a claim
 * the code checks by itself. `rehearsal` is the lab tenant's level; `activation` is a real tenant's.
 * Evidence about the tenant's data expires with the last succeeded cutover or rollback.
 */
import { Refusal } from "./runs";

interface EvidenceItem {
  readonly ref: string;
  /** When it was produced, ISO 8601. */
  readonly at: string;
}

export interface CutoverEvidence {
  readonly level: "rehearsal" | "activation";
  readonly items: Readonly<Record<string, EvidenceItem>>;
}

const REQUIRED: Readonly<Record<CutoverEvidence["level"], readonly string[]>> = {
  rehearsal: ["census", "exceptionCensusZero", "importAndDelta", "releaseWithC1", "b6InForce"],
  activation: ["census", "exceptionCensusZero", "shadowWindow7Days", "releaseWithC1", "b6InForce", "rt9Rehearsal", "rollbackTestedOnRt9", "prV2"],
};

/** The items that describe this tenant's data, so they must be newer than its last flip. */
const TENANT_DATA = new Set(["census", "exceptionCensusZero", "importAndDelta", "shadowWindow7Days"]);

export function checkEvidence(
  evidence: CutoverEvidence,
  rules: { readonly tenantId: string; readonly rehearsalTenantId: string | null; readonly lastFlipAt: Date | null },
): void {
  const required = REQUIRED[evidence.level];
  if (required === undefined) throw new Refusal("evidence_invalid", { level: evidence.level });
  if (evidence.level === "rehearsal" && rules.tenantId !== rules.rehearsalTenantId) {
    throw new Refusal("rehearsal_tenant_only", { rehearsalTenantId: rules.rehearsalTenantId });
  }
  const missing = required.filter((name) => {
    const item = evidence.items[name];
    return item === undefined || item === null || typeof item.ref !== "string" || item.ref.trim() === "" || Number.isNaN(Date.parse(item.at));
  });
  if (missing.length > 0) throw new Refusal("evidence_missing", { missing });
  const since = rules.lastFlipAt;
  if (since === null) return;
  const stale = required.filter((name) => TENANT_DATA.has(name) && Date.parse(evidence.items[name]!.at) <= since.getTime());
  if (stale.length > 0) throw new Refusal("evidence_stale", { stale, lastFlipAt: since.toISOString() });
}
