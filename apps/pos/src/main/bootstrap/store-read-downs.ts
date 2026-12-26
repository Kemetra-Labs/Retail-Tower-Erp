import { registerBranding, type BrandingDeps } from './branding.js';
import { resolveApiBaseUrl } from './env.js';
import { registerReceiptDetails, type ReceiptDetailsDeps } from './receipt-details.js';

export type StoreReadDownDeps = BrandingDeps & Pick<ReceiptDetailsDeps, 'operatorSessionManager'>;

/**
 * The paired terminal's read-downs of what its screens and receipts show: the
 * tenant branding (RT-475) and the store's receipt details (RTV-166).
 */
export function registerStoreReadDowns(deps: StoreReadDownDeps): void {
  registerBranding(deps);
  registerReceiptDetails({
    ...deps,
    apiBaseUrl: resolveApiBaseUrl(),
    now: () => new Date().toISOString(),
  });
}
