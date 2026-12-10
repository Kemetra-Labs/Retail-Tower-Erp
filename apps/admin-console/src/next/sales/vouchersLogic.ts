import { VOUCHER_STATUSES, type VoucherStatus, canReadVouchers } from "@/lib/voucherLogic";
import type { PillKind } from "../ui";

/**
 * RT-1761 (W7) Sales > Vouchers in VNext: paths, the issue panel, the status pills and who sees the
 * view. Classic reads and writes vouchers for the owner and tenant_admin only (`canReadVouchers`),
 * where the shell offers `/vouchers`; the server stays the authority (store scope, all-stores 403).
 */
export const VOUCHER_ISSUE_PANEL = "voucher-issue";

export function vouchersPath(voucherId?: string): string {
  return voucherId ? `/next/sales/vouchers/${voucherId}` : "/next/sales/vouchers";
}

export function canSeeVouchers(role: string | null | undefined, allowed: ReadonlySet<string>) {
  return canReadVouchers(role) && allowed.has("/vouchers");
}

/** A redeemed voucher reads done, a lapsed one as pending attention, a cancelled one muted. */
const PILLS: Readonly<Record<VoucherStatus, PillKind>> = {
  active: "info",
  redeemed: "ok",
  expired: "warn",
  cancelled: "unknown",
};

export function voucherPill(status: string): PillKind {
  return Object.hasOwn(PILLS, status) ? PILLS[status as VoucherStatus] : "crit";
}

/** The status filter from the URL; anything else is no filter. */
export function statusParam(raw: string | null): VoucherStatus | undefined {
  return (VOUCHER_STATUSES as readonly string[]).includes(raw ?? "")
    ? (raw as VoucherStatus)
    : undefined;
}
