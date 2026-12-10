/**
 * RT-1109 / RT-1761 (W7) what the issued codes can be handed to: a file download and the
 * clipboard. Shared by the classic issue drawer and the VNext issue sheet. The file is built from
 * the 201 body in memory (`buildCodesCsv`); its object URL is revoked once the browser has it.
 * Nothing here keeps a code anywhere.
 */
import { type VoucherIssueResponse, buildCodesCsv } from "./voucherLogic";

export function downloadCodes(batch: VoucherIssueResponse): void {
  const blob = new Blob([buildCodesCsv(batch)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `vouchers-${batch.batch_id}.csv`;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  // Revoked after the browser has taken the download; at once can cancel it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Every code of the batch on the clipboard, one per line. Resolves false when the browser refuses. */
export async function copyCodes(batch: VoucherIssueResponse): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(batch.vouchers.map((v) => v.code).join("\n"));
    return true;
  } catch {
    return false;
  }
}
