/**
 * RTV-168 — the support file bridge contract (`window.api.supportFile`).
 *
 * One action: a manager or admin saves one text file, through the Windows save
 * window, to send to support by hand. Main builds it from a fixed list of facts
 * and filtered logs; nothing is sent anywhere. The reply is a closed code only:
 * no path and no file content crosses the bridge.
 */
export const SUPPORT_FILE_IPC_CHANNELS = {
  SAVE: 'supportFile:save',
} as const;

export type SupportFileResult =
  | { readonly kind: 'saved' }
  | { readonly kind: 'cancelled' }
  | {
      readonly kind: 'refused';
      /** `not_allowed`: no live manager or admin session. */
      readonly reason: 'not_allowed' | 'busy' | 'disk_full' | 'not_writable' | 'failed';
    };

export interface SupportFileBridgeAPI {
  save(): Promise<SupportFileResult>;
}
