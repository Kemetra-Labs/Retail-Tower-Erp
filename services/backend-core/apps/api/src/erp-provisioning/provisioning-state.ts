/**
 * RT-1358 — the provisioning state machine as pure functions (no DB, no clock,
 * no DI). The recorded `status` is a display and audit trail (contract): what
 * exists on the site is the provisioner's truth. This module decides, from the
 * stored row and one acknowledgement, which patch the repository may write.
 *
 * Writers of `erp_provisioning_request` (all through the repository):
 *   - the provisioner feed, deciding with this module;
 *   - the unlock trigger (INSERT) and the manual mark-provisioned cancel, in the
 *     platform-admin context.
 * The worker sweep (`packages/db`) is the other writer; it checks the same
 * transition table, which lives in `packages/db` (RT-1389) and is re-exported here.
 */
import {
  ERP_PROVISIONING_ALLOWED_TRANSITIONS,
  ERP_PROVISIONING_STATUSES,
  erpProvisioningTransitionAllowed,
  type ErpProvisioningStatus,
} from "@data-pulse-2/db";

export const REQUEST_STATUSES = ERP_PROVISIONING_STATUSES;
export type RequestStatus = ErpProvisioningStatus;

export const TERMINAL_STATUSES: readonly RequestStatus[] = ["succeeded", "failed_permanent", "compensated", "cancelled"];

export const STEP_NAMES = ["claimed", "site_created", "erp_configured", "connector_installed", "credential_bound", "verified"] as const;
export type StepName = (typeof STEP_NAMES)[number];

export const STEP_OUTCOMES = ["done", "failed_transient", "permanently_rejected", "conflict", "capacity", "compatibility", "dependency"] as const;
export type StepOutcome = (typeof STEP_OUTCOMES)[number];
export type ErrorClass = Exclude<StepOutcome, "done">;

/** The status a `done` step moves the request to (`verified` -> `verifying`). */
const STEP_STATUS: Readonly<Record<StepName, RequestStatus>> = {
  claimed: "claimed",
  site_created: "site_created",
  erp_configured: "erp_configured",
  connector_installed: "connector_installed",
  credential_bound: "credential_bound",
  verified: "verifying",
};

/** Progress rank: a `done` step never moves the status backwards. */
const PROGRESS_RANK: Readonly<Partial<Record<RequestStatus, number>>> = {
  requested: 0,
  failed_retryable: 0,
  claimed: 1,
  site_created: 2,
  erp_configured: 3,
  connector_installed: 4,
  credential_bound: 5,
  verifying: 6,
};

function rank(status: RequestStatus): number {
  return PROGRESS_RANK[status] ?? -1;
}

export function isTerminal(status: RequestStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

/** Backoff of a failed_transient step: the 1st, 2nd and 3rd retry wait 1, 5 and 15 minutes. */
const TRANSIENT_BACKOFF_MS: readonly number[] = [60_000, 5 * 60_000, 15 * 60_000];
export const MAX_TRANSIENT_RETRIES = 3;
/** A `capacity` outcome is a hold, never a failure (OD-10): offered again after this. */
export const CAPACITY_HOLD_MS = 15 * 60_000;
/** The contract's lease floor: at least 15 minutes. */
export const MIN_LEASE_TTL_MS = 15 * 60_000;
/** The site ceiling per host label (OD-10): pull withholds new tenant.provision at or above it. */
export const SITE_CEILING_PER_HOST = 20;

/** The stored columns the decisions read. */
export interface RequestState {
  /** The request kind; absent in the pure state tests, which decide as for `tenant.provision`. */
  readonly kind?: string;
  readonly status: RequestStatus;
  readonly attemptFloor: number;
  readonly leaseHolder: string | null;
  readonly leaseExpiresAt: Date | null;
  /** The host that provisioned a `succeeded` request (migration 0112, RT-1389); null otherwise. */
  readonly provisionedHostLabel?: string | null;
  readonly notBefore: Date | null;
  readonly lastErrorClass: ErrorClass | null;
  readonly lastReason: string | null;
}

export function leaseIsLive(state: Pick<RequestState, "leaseExpiresAt">, now: Date): boolean {
  return state.leaseExpiresAt !== null && state.leaseExpiresAt.getTime() > now.getTime();
}

/**
 * "Outcome reported" is a DERIVED state, not a marker column: after a
 * `succeeded` outcome the request stays `verifying` with NO lease (holder, id and
 * expiry all NULL). A provisioner always holds a lease while it is `verifying`,
 * and the sweep never clears a `verifying` lease, so this is exactly the request
 * that waits for its first heartbeat. It is never offered again; the worker
 * sweep finishes or fails it. (No migration: the all-or-none lease CHECK allows it.)
 */
function outcomeReported(state: Pick<RequestState, "status" | "leaseExpiresAt">): boolean {
  return state.status === "verifying" && state.leaseExpiresAt === null;
}

/** Pull eligibility: non-terminal, outcome not yet reported, no live lease, not under a backoff. */
export function isOfferable(state: RequestState, now: Date): boolean {
  if (isTerminal(state.status) || state.status === "compensating") return false;
  if (outcomeReported(state)) return false;
  if (leaseIsLive(state, now)) return false;
  return state.notBefore === null || state.notBefore.getTime() <= now.getTime();
}

/** The columns a decision may change. */
export interface RequestPatch {
  readonly status?: RequestStatus;
  readonly attempt?: number;
  readonly attemptFloor: number;
  /** `take`: new lease id and holder; `renew`: same lease, new expiry; `clear`: no lease. */
  readonly lease: "take" | "renew" | "clear";
  readonly notBefore: Date | null;
  readonly lastErrorClass: ErrorClass | null;
  readonly lastReason: string | null;
  readonly terminal: boolean;
  /** Alert-worthy (retry cap spent): the service audits `erp.provisioning.failed`. */
  readonly alert: boolean;
  /**
   * RT-1694: a `tenant.vat.apply` request's `verified` acknowledgement. The patch moves it to `verifying` and the
   * service records `succeeded` in the same transaction (the kind sends no `succeeded` outcome).
   */
  readonly finish?: boolean;
}

export interface StepAckInput {
  readonly host: string;
  readonly step: StepName;
  readonly outcome: StepOutcome;
  readonly attempt: number;
  readonly reason: string | null;
  readonly now: Date;
  /** failed_transient rows already recorded for this step in this generation. */
  readonly priorTransientFailures: number;
  /** A connector credential was issued for the registration under this request. */
  readonly credentialIssued: boolean;
}

export type StepDecision =
  | { readonly kind: "apply"; readonly patch: RequestPatch }
  | { readonly kind: "lease_lost" }
  | { readonly kind: "idempotency_key_conflict" }
  | { readonly kind: "invalid_transition"; readonly reason: string };

function holdsLease(state: RequestState, host: string, now: Date): boolean {
  return leaseIsLive(state, now) && state.leaseHolder === host;
}

type PatchBase = Pick<RequestPatch, "attemptFloor" | "notBefore" | "lastErrorClass" | "lastReason" | "terminal" | "alert">;

/**
 * Decide one step acknowledgement. The caller has already answered an exact
 * replay (same request, step and attempt with the same outcome) and a same-key
 * different-outcome conflict from the step log; this covers the rest.
 */
const VAT_APPLY_STEPS: readonly StepName[] = ["claimed", "erp_configured", "verified"];

/** The refusals that come before the outcome: no lease, a replayed attempt, a step the kind does not run. */
function refuseStepAck(state: RequestState, ack: StepAckInput): StepDecision | null {
  if (isTerminal(state.status) || state.status === "compensating") return { kind: "lease_lost" };
  const leased = holdsLease(state, ack.host, ack.now) || (ack.step === "claimed" && isOfferable(state, ack.now));
  if (!leased) return { kind: "lease_lost" };
  if (ack.attempt <= state.attemptFloor) return { kind: "idempotency_key_conflict" };
  // RT-1694: a step `tenant.vat.apply` does not run is refused whatever its outcome (a failure outcome on it too).
  if (state.kind === VAT_APPLY_KIND && !VAT_APPLY_STEPS.includes(ack.step)) {
    return { kind: "invalid_transition", reason: `${ack.step} is not a tenant.vat.apply step` };
  }
  return null;
}

export function decideStepAck(state: RequestState, ack: StepAckInput): StepDecision {
  const refused = refuseStepAck(state, ack);
  if (refused !== null) return refused;
  const claiming = ack.step === "claimed";
  const base: PatchBase = { attemptFloor: ack.attempt, notBefore: null, lastErrorClass: null, lastReason: null, terminal: false, alert: false };

  if (ack.outcome === "done") return doneDecision(state, ack, base);
  if (claiming) return { kind: "invalid_transition", reason: "claimed only takes outcome done" };

  switch (ack.outcome) {
    case "failed_transient": {
      if (ack.priorTransientFailures >= MAX_TRANSIENT_RETRIES) {
        return {
          kind: "apply",
          patch: { ...base, status: "failed_permanent", lease: "clear", lastErrorClass: "failed_transient", lastReason: ack.reason, terminal: true, alert: true },
        };
      }
      const wait = TRANSIENT_BACKOFF_MS[ack.priorTransientFailures] ?? TRANSIENT_BACKOFF_MS[TRANSIENT_BACKOFF_MS.length - 1]!;
      return {
        kind: "apply",
        patch: {
          ...base,
          status: "failed_retryable",
          attempt: ack.priorTransientFailures + 1,
          lease: "clear",
          notBefore: new Date(ack.now.getTime() + wait),
          lastErrorClass: "failed_transient",
          lastReason: ack.reason,
        },
      };
    }
    case "capacity":
      return {
        kind: "apply",
        patch: {
          ...base,
          status: "failed_retryable",
          lease: "clear",
          notBefore: new Date(ack.now.getTime() + CAPACITY_HOLD_MS),
          lastErrorClass: "capacity",
          lastReason: ack.reason,
        },
      };
    default:
      // permanently_rejected, conflict, compatibility, dependency: record and keep the
      // lease; the terminal outcome call moves the request to failed_permanent.
      return { kind: "apply", patch: { ...base, lease: "renew", lastErrorClass: ack.outcome, lastReason: ack.reason } };
  }
}

/** RT-1694 (provisioning-feed.yaml 1.3.0-draft "VAT switch"): the only steps of a `tenant.vat.apply` request. */
export const VAT_APPLY_KIND = "tenant.vat.apply";

/**
 * A `tenant.vat.apply` request runs `claimed` → `erp_configured` → `verified`; `verified` finishes it. No site, no
 * Connector install and no credential: every other step is refused.
 */
function vatApplyDone(state: RequestState, ack: StepAckInput, base: PatchBase): StepDecision | null {
  if (state.kind !== VAT_APPLY_KIND || ack.step === "claimed") return null;
  if (rank(state.status) < rank("claimed")) return { kind: "invalid_transition", reason: "step before claimed" };
  if (ack.step === "erp_configured") {
    const forward = rank("erp_configured") > rank(state.status);
    return { kind: "apply", patch: { ...base, ...(forward ? { status: "erp_configured" as const } : {}), lease: "renew" } };
  }
  if (rank(state.status) < rank("erp_configured")) return { kind: "invalid_transition", reason: "verified before erp_configured" };
  return { kind: "apply", patch: { ...base, status: "verifying", lease: "renew", finish: true } };
}

function doneDecision(state: RequestState, ack: StepAckInput, base: PatchBase): StepDecision {
  const vat = vatApplyDone(state, ack, base);
  if (vat !== null) return vat;
  const target = STEP_STATUS[ack.step];
  if (ack.step === "claimed") {
    // A fresh claim starts at `claimed`; taking over a stale lease keeps the recorded progress.
    const keep = rank(state.status) > rank("claimed");
    return { kind: "apply", patch: { ...base, ...(keep ? {} : { status: "claimed" as const }), lease: "take" } };
  }
  if (rank(state.status) < rank("claimed")) return { kind: "invalid_transition", reason: "step before claimed" };
  if (ack.step === "credential_bound" && !ack.credentialIssued) {
    return { kind: "invalid_transition", reason: "credential_bound before a credential was issued" };
  }
  if (ack.step === "verified" && rank(state.status) < rank("credential_bound")) {
    return { kind: "invalid_transition", reason: "verified before credential_bound" };
  }
  const forward = rank(target) > rank(state.status);
  return { kind: "apply", patch: { ...base, ...(forward ? { status: target } : {}), lease: "renew" } };
}

export type OutcomeName = "succeeded" | "permanently_rejected" | "conflict";

export type OutcomeDecision =
  | { readonly kind: "lease_lost" }
  | { readonly kind: "invalid_transition"; readonly reason: string }
  /** succeeded and the first heartbeat already arrived: finish now. */
  | { readonly kind: "finish_succeeded" }
  /** succeeded: wait for the first heartbeat (the sweep finishes it). */
  | { readonly kind: "hold_for_heartbeat" }
  | { readonly kind: "fail_permanent"; readonly errorClass: "permanently_rejected" | "conflict"; readonly reason: string }
  /** The same logical outcome again: nothing changes. */
  | { readonly kind: "replay" };

/**
 * The same logical outcome again, from the host that gave it: the holder (a failed row from before
 * RT-1389 may still carry its ended lease), the host recorded on a `succeeded` request, or the audited
 * reporter (while it waits for the heartbeat, or of a permanent failure).
 */
function isOutcomeReplay(state: RequestState, host: string, outcome: OutcomeName, reportedBy: string | null): boolean {
  if ((state.leaseHolder ?? state.provisionedHostLabel ?? reportedBy) !== host) return false;
  if (outcome === "succeeded") return state.status === "succeeded" || outcomeReported(state);
  return state.status === "failed_permanent" && state.lastErrorClass === outcome;
}

export function decideOutcome(
  state: RequestState,
  input: {
    readonly host: string;
    readonly outcome: OutcomeName;
    readonly reason: string | null;
    readonly now: Date;
    readonly heartbeatSeen: boolean;
    /** The host that reported `succeeded`, read from the audit trail (the request keeps no holder while it waits). */
    readonly reportedBy?: string | null;
  },
): OutcomeDecision {
  // RT-1694: a `tenant.vat.apply` request finishes on `verified`; a `succeeded` outcome changes nothing.
  if (state.kind === VAT_APPLY_KIND && input.outcome === "succeeded") return { kind: "lease_lost" };
  if (isOutcomeReplay(state, input.host, input.outcome, input.reportedBy ?? null)) return { kind: "replay" };
  if (isTerminal(state.status) || state.status === "compensating") return { kind: "lease_lost" };
  if (!holdsLease(state, input.host, input.now)) return { kind: "lease_lost" };
  if (input.outcome === "succeeded") {
    if (state.status !== "verifying") return { kind: "invalid_transition", reason: "succeeded needs the verified step first" };
    return input.heartbeatSeen ? { kind: "finish_succeeded" } : { kind: "hold_for_heartbeat" };
  }
  return { kind: "fail_permanent", errorClass: input.outcome, reason: input.reason ?? input.outcome };
}

/** The status transitions any writer may perform: the shared `packages/db` table (RT-1389). */
export const ALLOWED_TRANSITIONS = ERP_PROVISIONING_ALLOWED_TRANSITIONS;

export function transitionAllowed(from: RequestStatus, to: RequestStatus): boolean {
  return erpProvisioningTransitionAllowed(from, to);
}
