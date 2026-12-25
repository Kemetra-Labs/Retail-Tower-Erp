/**
 * RTV-101 — the void cash lines of a recorded close with what the server finds
 * about each of them NOW: a sale or a void that arrived after the close
 * corrects the picture, so nothing found is stored. What became of a payout
 * (`outcome`) is the stored fact of the close itself.
 */
import type { PoolClient } from "pg";

import {
  ShiftStoreUserReader,
  exceptionFindings,
  payoutFindings,
  readVoidCashLines,
  readVoidClaims,
  reusedApprovals,
  standingFinding,
  type ShiftRefundSettlementReader,
  type VoidCashLineRow,
} from "../pos-shifts";
import type { AssessedVoidCashLine } from "./shift-closes.projections";

/** The close whose lines are read. */
export interface VoidCashReadTarget {
  readonly shiftId: string;
  readonly tenantId: string;
  readonly storeId: string;
  readonly deviceId: string;
  readonly currencyCode: string;
}

type ExceptionLine = Extract<VoidCashLineRow, { kind: "exception" }>;
type PayoutLine = Extract<VoidCashLineRow, { kind: "payout" }>;

const isException = (line: VoidCashLineRow): line is ExceptionLine => line.kind === "exception";
const isPayout = (line: VoidCashLineRow): line is PayoutLine => line.kind === "payout";
const distinct = (values: ReadonlyArray<string>): string[] => [...new Set(values)];

/** The approvers who are an active manager of the store today. */
async function verifiedApprovers(
  client: PoolClient,
  target: VoidCashReadTarget,
  userIds: ReadonlyArray<string>,
): Promise<Set<string>> {
  const users = new ShiftStoreUserReader();
  const verified = new Set<string>();
  for (const userId of distinct(userIds)) {
    if (standingFinding(await users.approverStanding(client, { scope: target, userId })) === null) verified.add(userId);
  }
  return verified;
}

/** The lines of `target`'s close, in the order the till sent them; see the file comment. */
export async function readAssessedVoidCash(
  client: PoolClient,
  sales: ShiftRefundSettlementReader,
  target: VoidCashReadTarget,
): Promise<AssessedVoidCashLine[]> {
  const lines = await readVoidCashLines(client, target);
  if (lines.length === 0) return [];
  const payouts = lines.filter(isPayout);
  const exceptions = lines.filter(isException);
  const voided = await sales.readVoidedSales(client, target, payouts.map((line) => line.void_ref));
  const tillSales = await sales.readTillSales(client, target, distinct(exceptions.map((line) => line.sale_external_id)));
  const voidIds = [...voided, ...tillSales].flatMap((sale) => (sale.voidId === null ? [] : [sale.voidId]));
  const claims = await readVoidClaims(client, target.tenantId, distinct(voidIds));
  const approvers = await verifiedApprovers(client, target, exceptions.map((line) => line.approved_by_user_id));
  const reused = await reusedApprovals(client, target.tenantId, distinct(exceptions.map((line) => line.approval_id)));
  const byVoid = new Map(voided.map((sale) => [sale.voidId, sale]));
  const byExternalId = new Map(tillSales.map((sale) => [sale.externalId, sale]));

  return lines.map((line) => {
    if (isPayout(line)) {
      const sale = byVoid.get(line.void_ref);
      const holder = claims.get(line.void_ref);
      const claimedElsewhere = holder !== undefined && holder !== target.shiftId;
      const findings = payoutFindings(sale, { amount: line.amount, claimedElsewhere }, target);
      return { line, saleId: sale?.saleId ?? null, findings };
    }
    const sale = byExternalId.get(line.sale_external_id);
    const facts = {
      amount: line.amount,
      voidPaid: claims.has(sale?.voidId ?? ""),
      approverVerified: approvers.has(line.approved_by_user_id),
      approvalReused: reused.has(line.approval_id),
    };
    return { line, saleId: sale?.saleId ?? null, findings: exceptionFindings(sale, facts, target) };
  });
}
