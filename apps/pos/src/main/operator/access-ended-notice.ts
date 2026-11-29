import type { AccessEndedNoticeView } from '../../shared/bridge-api.js';
import type { SessionManager } from './session-manager.js';

/**
 * RT-1622 (owner decisions 1 and 2) — the "access ended" notice main holds for
 * the renderer's operator-selection screen.
 *
 * The cashier admission keeper raises it when a heartbeat or offline reconcile
 * 403 names `authorization_revoked` (contract pos-cashier-admissions
 * 1.3.0-draft): that cashier's own access at this store ended. The session is
 * latched and ended `account_disabled_mid_session` exactly as for any 403; this
 * notice only tells the operator why. It stays until dismissed, and any next
 * session start clears it so the next operator never inherits it.
 *
 * In memory only (no migration, owner decision 1). The view names nothing: the
 * operator id is held main-side only, so the notice is attributable in a
 * debugger, and is never bridged.
 */
export interface AccessEndedNotice {
  /** The cashier `operator_id` whose access ended; replaces any pending notice. */
  raise(operator_id: string): void;
  /** `{ kind: 'access_ended' }` while one is pending, else null. */
  view(): AccessEndedNoticeView | null;
  dismiss(): void;
}

export function createAccessEndedNotice(
  sessionManager: Pick<SessionManager, 'onStarted'>,
): AccessEndedNotice {
  let pendingFor: string | null = null;
  sessionManager.onStarted(() => {
    pendingFor = null;
  });
  return {
    raise(operator_id) {
      pendingFor = operator_id;
    },
    view() {
      return pendingFor === null ? null : { kind: 'access_ended' };
    },
    dismiss() {
      pendingFor = null;
    },
  };
}
