import { canReadPayers } from "@/lib/payerAccess";

/**
 * RT-1762 (W8) Sales > Payers in VNext: the create panel and who sees the view. Classic reads and
 * creates payer accounts for the owner and tenant_admin only (`canReadPayers`, the API's
 * `@Roles`), where the shell offers `/payer-accounts`; the server stays the authority.
 */
export const PAYER_NEW_PANEL = "payer-new";

export const PAYERS_PATH = "/next/sales/payers";

export function canSeePayers(role: string | null | undefined, allowed: ReadonlySet<string>) {
  return canReadPayers(role) && allowed.has("/payer-accounts");
}
