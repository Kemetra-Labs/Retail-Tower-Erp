/**
 * RT-1694: the apply status of a tenant's latest VAT setting revision on its ERP site
 * (`tenant-vat-setting.openapi.yaml` 1.0.0-draft, "Apply status"). Pure: the service reads the facts, this decides.
 *
 * The site is what posting follows (the Connector reads the template's `disabled` flag for each Sales Invoice), so a
 * revision is `applied` only once a provisioning request that carried it SUCCEEDED on the site:
 *   - no provisioned site                          → `not_provisioned` (the tenant.provision request carries it);
 *   - no revision yet                              → `applied`: the site holds the default `false` (a site made before
 *                                                    RT-1694 has no VAT template, which posts no VAT either);
 *   - a request carrying the latest revision succeeded → `applied` at its terminal time;
 *   - else one ended `failed_permanent` or `cancelled` with no newer one open → `failed`, with its error class;
 *   - else                                         → `pending` (an open request carries it, or none does yet: until
 *                                                    `tenant.vat.apply` is switched on, a change to an existing site
 *                                                    stays pending).
 */
export const VAT_APPLY_STATUSES = ["not_provisioned", "pending", "applied", "failed"] as const;
export type VatApplyStatus = (typeof VAT_APPLY_STATUSES)[number];

export const VAT_FAILURE_CODES = [
  "failed_transient",
  "permanently_rejected",
  "conflict",
  "capacity",
  "compatibility",
  "dependency",
] as const;
export type VatFailureCode = (typeof VAT_FAILURE_CODES)[number];

export interface VatApply {
  readonly status: VatApplyStatus;
  readonly appliedAt: string | null;
  readonly failureCode: VatFailureCode | null;
}

/** A provisioning request that carried the latest revision (`vat_revision_id` = it). */
export interface VatCarrier {
  readonly status: string;
  readonly terminalAt: Date | null;
  readonly lastErrorClass: string | null;
  readonly createdAt: Date;
}

export interface VatSiteFacts {
  /** A `tenant.provision` request succeeded, or the registration was adopted with a provisioner host binding. */
  readonly provisioned: boolean;
  /** When the site was provisioned, if known (the succeeded `tenant.provision`'s terminal time). */
  readonly provisionedAt: Date | null;
  readonly latestRevisionId: string | null;
  /** The requests that carried the latest revision, any status. */
  readonly carriers: readonly VatCarrier[];
}

const ENDED_WITHOUT_APPLYING = new Set(["failed_permanent", "cancelled", "compensated"]);
const TERMINAL = new Set(["succeeded", "failed_permanent", "compensated", "cancelled"]);

function failureCodeOf(value: string | null): VatFailureCode | null {
  return (VAT_FAILURE_CODES as readonly string[]).includes(value ?? "") ? (value as VatFailureCode) : null;
}

export function vatApplyStatus(facts: VatSiteFacts): VatApply {
  if (!facts.provisioned) return { status: "not_provisioned", appliedAt: null, failureCode: null };
  if (facts.latestRevisionId === null) {
    return { status: "applied", appliedAt: facts.provisionedAt?.toISOString() ?? null, failureCode: null };
  }
  const succeeded = facts.carriers
    .filter((c) => c.status === "succeeded" && c.terminalAt !== null)
    .sort((a, b) => b.terminalAt!.getTime() - a.terminalAt!.getTime())[0];
  if (succeeded) return { status: "applied", appliedAt: succeeded.terminalAt!.toISOString(), failureCode: null };
  const open = facts.carriers.some((c) => !TERMINAL.has(c.status));
  const ended = facts.carriers
    .filter((c) => ENDED_WITHOUT_APPLYING.has(c.status))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  if (!open && ended) return { status: "failed", appliedAt: null, failureCode: failureCodeOf(ended.lastErrorClass) };
  return { status: "pending", appliedAt: null, failureCode: null };
}
