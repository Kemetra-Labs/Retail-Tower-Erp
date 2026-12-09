/**
 * A manual discount's approver, checked at first capture (owner decision 2026-12-09, security audit, "accept
 * and flag", option "check what's checkable"; migration 0161, `pos-sales/sales.yaml` 1.32.0-draft).
 *
 * `CaptureSaleLineDiscount` carries the till's CLAIM of who authorized a discount (`authoritySource`,
 * `approverRole`, optionally `approverUserId`); the server never refused on it and still does not. Each
 * discounted line now records a server-derived verdict, `sale_lines.discount_approver_check`:
 *   - `manager_session`: the approver is the sale's Transaction Operator (`sales.created_by`: the
 *     authenticated operator, or the RT-224 device-path cashier); that user's CURRENT standing in the sale's
 *     tenant and store is checked with the void-approval / shift-close rule (`standingFinding`);
 *   - `cashier_approval`: the server does not know the approver (the till names it only as a POS operator id):
 *     `approver_not_sent`, a neutral fact. Only when the till did send `approverUserId` is THAT user checked;
 *   - no discount: null.
 * A check reads `verified`, or the finding (`inactive_membership` | `not_manager` | `no_store_access`).
 *
 * Frozen at first capture: computed once on the capture transaction (after every refusal, before the lines are
 * written), stored on the line, never hashed and never accepted from the request. A replay reads the stored
 * value back; standing that changes later never rewrites it (sale_lines has no UPDATE grant).
 *
 * A failing standing query is not caught: on a pg client it aborts the transaction, so the capture fails as
 * any database error does (the till retries), like the credit-operator check on the same client.
 */
import type { Logger } from "@data-pulse-2/shared";
import type { PoolClient } from "pg";

import { createApiLogger } from "../../common/api-logger";
import { ShiftStoreUserReader, standingFinding, type ApproverStanding } from "../../pos-shifts";
import type { CaptureSaleLineDiscountDto } from "./dto/capture-sale-request.dto";
import { recordSaleDiscountApproverUnverified, type DiscountApproverFinding } from "./sale-discount-approver.metrics";

/** The stored verdict (the 0161 CHECK's vocabulary). */
export type DiscountApproverCheck = "verified" | "approver_not_sent" | DiscountApproverFinding;

/** The warning's fixed `event` (dashboards and alerts key on it). */
export const DISCOUNT_APPROVER_UNVERIFIED_EVENT = "sale.discount.approver_unverified";

/** Reads one user's standing in a tenant and store (`ShiftStoreUserReader` in production). */
export interface ApproverStandingReader {
  approverStanding(
    client: PoolClient,
    user: { readonly scope: { readonly tenantId: string; readonly storeId: string }; readonly userId: string },
  ): Promise<ApproverStanding | null>;
}

/** A line's verdict and, for an unverified approver, the signal to emit once the capture is committed. */
export interface DiscountApproverChecks {
  /** One entry per line, in line order; null on a line without a manual discount. */
  readonly checks: ReadonlyArray<DiscountApproverCheck | null>;
  readonly findings: ReadonlyArray<{
    readonly reason: DiscountApproverFinding;
    readonly authoritySource: CaptureSaleLineDiscountDto["authoritySource"];
  }>;
}

const FINDINGS: ReadonlySet<string> = new Set<DiscountApproverFinding>(["inactive_membership", "not_manager", "no_store_access"]);

/** Narrows a standing finding or verdict to the stored finding vocabulary. */
function isFinding(value: string): value is DiscountApproverFinding {
  return FINDINGS.has(value);
}
const defaultReader: ApproverStandingReader = new ShiftStoreUserReader();

/**
 * The user whose standing decides the line's verdict; undefined when the server does not know the approver.
 * `operatorUserId` is undefined when the sale's recorded operator is not the till's (a Console repair of an
 * envelope-path sale records the repairer): a `manager_session` line then reads `approver_not_sent`.
 */
function approverOf(discount: CaptureSaleLineDiscountDto, operatorUserId: string | undefined): string | undefined {
  return discount.authoritySource === "manager_session" ? operatorUserId : discount.approverUserId;
}

function verdictOf(standing: ApproverStanding | null): DiscountApproverCheck {
  const finding = standingFinding(standing);
  if (finding === null) return "verified";
  // standingFinding never returns the shift-close-only reasons; refuse to store anything outside the CHECK.
  if (!isFinding(finding)) throw new Error(`unexpected standing finding for a discount approver: ${finding}`);
  return finding;
}

/**
 * Every line's verdict for a FIRST capture, on its transaction client: one standing read per distinct
 * approver (sequential, one PoolClient), none when no line names a checkable approver.
 */
export async function checkLineDiscountApprovers(
  client: PoolClient,
  sale: {
    readonly scope: { readonly tenantId: string; readonly storeId: string };
    /** The till's Transaction Operator; undefined when the server does not know who rang the sale. */
    readonly operatorUserId: string | undefined;
    readonly lines: ReadonlyArray<{ readonly discount?: CaptureSaleLineDiscountDto | undefined }>;
  },
  reader: ApproverStandingReader = defaultReader,
): Promise<DiscountApproverChecks> {
  const verdicts = new Map<string, DiscountApproverCheck>();
  const checks: Array<DiscountApproverCheck | null> = [];
  const findings: Array<DiscountApproverChecks["findings"][number]> = [];
  for (const { discount } of sale.lines) {
    if (discount === undefined) {
      checks.push(null);
      continue;
    }
    const userId = approverOf(discount, sale.operatorUserId);
    let verdict: DiscountApproverCheck = "approver_not_sent";
    if (userId !== undefined) {
      // sequential: one PoolClient; a repeated approver reuses the first read.
      const known = verdicts.get(userId) ?? verdictOf(await reader.approverStanding(client, { scope: sale.scope, userId }));
      verdicts.set(userId, known);
      verdict = known;
    }
    checks.push(verdict);
    if (isFinding(verdict)) findings.push({ reason: verdict, authoritySource: discount.authoritySource });
  }
  return { checks, findings };
}

let moduleLogger: Pick<Logger, "warn"> | undefined;

/**
 * One counter increment and one warning per unverified line, after the capture committed. Only allowlisted
 * fields: the event, the closed reason and authority source, the outcome; no id, amount or name. Never throws:
 * the sale is recorded either way.
 */
export function reportDiscountApproverFindings(
  findings: DiscountApproverChecks["findings"],
  logger?: Pick<Logger, "warn">,
): void {
  for (const finding of findings) {
    const fields = { reason: finding.reason, authority_source: finding.authoritySource };
    try {
      recordSaleDiscountApproverUnverified(fields);
    } catch {
      // A signal only.
    }
    try {
      const sink = logger ?? (moduleLogger ??= createApiLogger("sales.discount-approver"));
      sink.warn(
        { event: DISCOUNT_APPROVER_UNVERIFIED_EVENT, ...fields, outcome: "recorded" },
        "sale capture: manual discount approver not verified; sale recorded",
      );
    } catch {
      // As above.
    }
  }
}
