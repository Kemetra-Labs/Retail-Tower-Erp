/**
 * RTV-153 — what is waiting: a till with old unsent sales, a till that went silent, a posting ERPNext has not taken.
 * Every read goes through the owning module's port, on the CALLER's client (its transaction and tenant GUC). Nothing
 * is written. The limits are in `waiting-limits.ts`.
 */
import type { PoolClient } from "pg";

import { lastTillReports, type TillReport } from "../device-health";
import { pairedTills, type PairedTill } from "../devices";
import { postingWaitingCounts } from "../erp-sync";
import { tillsWithSaleSince } from "../sales";
import { liveStoreNames } from "../stores";
import type { StoreCondition } from "./sync-failure-alert.template";
import { WAITING_LIMITS } from "./waiting-limits";

export const WAITING_CONDITIONS = ["till_unsent_sales", "till_silent", "posting_waiting"] as const;
export type WaitingCondition = (typeof WAITING_CONDITIONS)[number];

export const isWaitingCondition = (condition: string): condition is WaitingCondition =>
  (WAITING_CONDITIONS as readonly string[]).includes(condition);

export interface WaitingObservation {
  readonly storeId: string;
  readonly storeName: string;
  readonly condition: StoreCondition;
  readonly failureCount: number;
  /** The till, for the two till conditions. */
  readonly deviceId?: string;
  readonly tillName?: string;
}

/** A till's name in an email: its label on one line, else the end of its id. */
function tillName(till: PairedTill): string {
  const label = (till.label ?? "").replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
  return label === "" ? `ending ${till.deviceId.slice(-4)}` : label.slice(0, 80);
}

/** The later of the two clocks Retail Tower keeps for a till. */
function lastContact(till: PairedTill, report: TillReport | undefined): Date | null {
  const times = [till.lastSeenAt, report?.reportedAt].filter((t): t is Date => t !== null && t !== undefined);
  return times.length === 0 ? null : new Date(Math.max(...times.map((t) => t.getTime())));
}

/** How many sales were unsent for too long when the till last reported; 0 when none. */
function oldUnsent(report: TillReport | undefined): number {
  if (!report?.unsentSales || report.oldestUnsentAt === null || report.tillClockAt === null) return 0;
  // Both times are the till's own, so its clock error cancels out; without its clock the age is unknown.
  const age = report.tillClockAt.getTime() - report.oldestUnsentAt.getTime();
  return age > WAITING_LIMITS.unsentOldestMs ? report.unsentSales : 0;
}

/** The tills whose last beat cannot say how old their unsent sales are: that is no proof they were sent. */
export async function tillsWithUnknownQueue(client: PoolClient, tenantId: string): Promise<Set<string>> {
  const reports = [...(await lastTillReports(client, tenantId)).values()];
  return new Set(
    reports.filter((r) => r.unsentSales === null || (r.unsentSales > 0 && r.tillClockAt === null)).map((r) => r.deviceId),
  );
}

export async function observeWaiting(
  client: PoolClient,
  tenantId: string,
  now: Date,
): Promise<WaitingObservation[]> {
  const tills = await pairedTills(client, tenantId);
  const reports = await lastTillReports(client, tenantId);
  const postings = await postingWaitingCounts(client, tenantId, new Date(now.getTime() - WAITING_LIMITS.postingWaitMs));
  const storeIds = [...new Set([...tills.map((t) => t.storeId), ...postings.map((p) => p.storeId)])];
  const names = await liveStoreNames(client, tenantId, storeIds, { activeOnly: true });

  const silent = tills.flatMap((till) => {
    const report = reports.get(till.deviceId);
    const contact = lastContact(till, report);
    if (contact === null || !names.has(till.storeId)) return [];
    const limit = report?.unsentSales ? WAITING_LIMITS.silentWithUnsentMs : WAITING_LIMITS.silentMs;
    return now.getTime() - contact.getTime() > limit ? [{ till, contact }] : [];
  });
  const sold = await tillsWithSaleSince(
    client,
    tenantId,
    silent.map((s) => ({
      deviceId: s.till.deviceId,
      since: new Date(s.contact.getTime() - WAITING_LIMITS.recentSaleMs),
      until: new Date(s.contact.getTime() + WAITING_LIMITS.tillClockSkewMs),
    })),
  );

  const found: WaitingObservation[] = [];
  const add = (storeId: string, condition: WaitingCondition, failureCount: number, till?: PairedTill): void => {
    const storeName = names.get(storeId);
    if (storeName === undefined) return;
    found.push({
      storeId,
      storeName,
      condition,
      failureCount,
      ...(till === undefined ? {} : { deviceId: till.deviceId, tillName: tillName(till) }),
    });
  };
  for (const till of tills) {
    const unsent = oldUnsent(reports.get(till.deviceId));
    if (unsent > 0) add(till.storeId, "till_unsent_sales", unsent, till);
  }
  for (const { till } of silent) {
    if (sold.has(till.deviceId)) add(till.storeId, "till_silent", 1, till);
  }
  for (const posting of postings) add(posting.storeId, "posting_waiting", posting.failureCount);
  return found;
}
