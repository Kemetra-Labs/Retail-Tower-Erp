/** Whether an ack still answers the offer a posting row is on. */
import { saysDrawerCashPosted } from "../drawer-cash/drawer-cash-work-item";
import { saysWriteOffPosted } from "../write-off/write-off-work-item";

interface AckVersion {
  readonly outcome: string;
  readonly resolutionVersion?: number;
}

export function saysFixedBodyPosted(ack: { readonly outcome: string }, row: { readonly kind?: string }): boolean {
  return saysDrawerCashPosted(ack, row) || saysWriteOffPosted(ack, row);
}

/**
 * RT-332: the connector echoed a resolution version that is not the row's
 * current frozen version. Rows without a frozen version (pre-0037) and acks
 * without an echo (older connectors) are never stale.
 * RTV-111, RTV-32: nor is a `posted` drawer cash fact or write-off. Sending it again changes only the version, never
 * the body, so the entry an earlier offer made is the right one.
 */
export function isStaleResolution(
  input: AckVersion,
  row: { current_resolution_version: number | null; kind?: string },
): boolean {
  if (saysFixedBodyPosted(input, row)) return false;
  return (
    input.resolutionVersion !== undefined &&
    row.current_resolution_version !== null &&
    input.resolutionVersion !== row.current_resolution_version
  );
}

/**
 * RT-333: a `failed_transient` / `permanently_rejected` ack from a superseded
 * resolution version reports on a resolution that no longer applies. (A stale
 * `posted` / `reconciliation_required` still records reconciliation: an ERP
 * document exists.)
 */
export function isSupersededAttempt(
  input: AckVersion,
  row: { current_resolution_version: number | null; kind?: string },
): boolean {
  return (
    (input.outcome === "failed_transient" || input.outcome === "permanently_rejected") &&
    isStaleResolution(input, row)
  );
}

/**
 * RT-332: the ack reports that an ERP document exists that does not match the
 * intent's current frozen resolution.
 */
export function reportsReconciliation(
  input: AckVersion,
  row: { current_resolution_version: number | null; kind?: string },
): boolean {
  return (
    input.outcome === "reconciliation_required" ||
    (input.outcome === "posted" && isStaleResolution(input, row))
  );
}
