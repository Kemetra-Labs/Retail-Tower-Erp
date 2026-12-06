/**
 * The pure part of the Sales list's smart insight: what the loaded rows say
 * needs attention. Lives in the neutral sales-core folder so the VNext Sales
 * workspace reuses it (RT-1723 D2); the legacy card renders it.
 */
import type { MessageKey } from "@/i18n";

export type InsightKind = "failedPosting" | "needsRepair";

export const INSIGHT_TEXT = {
  failedPosting: "sales.insight.failedPosting",
  needsRepair: "sales.insight.needsRepair",
} as const satisfies Record<InsightKind, MessageKey>;

/**
 * What the loaded rows say needs attention, or null when nothing does. Only
 * the two states the insight names are read; a voided or returned row is not
 * attention on its own. A row that both failed to post and needs repair
 * counts in both, but only the failed-posting line shows (priority above).
 */
export function salesInsightOf(
  rows: readonly { syncStatus: string; erpPostingState: string }[],
): { kind: InsightKind; count: number } | null {
  const failed = rows.filter((s) => s.erpPostingState === "failed").length;
  if (failed > 0) return { kind: "failedPosting", count: failed };
  const repair = rows.filter((s) => s.syncStatus === "failed-needs-repair").length;
  if (repair > 0) return { kind: "needsRepair", count: repair };
  return null;
}
