/**
 * RT-454 S3 — the Backend-Core credential for the tracked-lines operations, resolved in main only from the
 * live operator session (as `captureSale` and the sales history do, RT-542 OD-534-1):
 *
 *   • manager / admin → the session's own `pos_operator` envelope;
 *   • cashier → the paired device token plus the cashier's own backend user id as `operatorUserId`. The
 *     TLV accepts that claim only with a live cashier admission, so a cashier without an online admission
 *     (PIN-only or offline sign-in) has no credential and tracked lines are unavailable.
 *
 * Nothing here is logged or bridged.
 */

import type { OperatorSessionRecord } from '../operator/session-manager.js';
import type { TrackedLineCredential } from './tracked-lines-client.js';

/** The session fields the credential depends on (main-only fields included). */
type SessionFields = Pick<
  OperatorSessionRecord,
  'role' | 'backend_session_id' | 'admission_id' | 'user_id'
>;

export interface TrackedLineCredentialDeps {
  readonly getSessionRecord: () => SessionFields | null;
  /** The sendable device token (null unless paired and not revoked); the cashier path. */
  readonly readDeviceToken: () => Promise<string | null>;
  /** The envelope held for a backend session, or null; the manager / admin path. */
  readonly getEnvelope: (backendSessionId: string) => string | null;
}

function present(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.length > 0;
}

export function createTrackedLineCredentialResolver(
  deps: TrackedLineCredentialDeps,
): () => Promise<TrackedLineCredential | null> {
  return async () => {
    const record = deps.getSessionRecord();
    if (record === null) return null;
    if (record.role !== 'cashier') {
      const token = deps.getEnvelope(record.backend_session_id);
      return present(token) ? { kind: 'envelope', token } : null;
    }
    if (!present(record.admission_id) || !present(record.user_id)) return null;
    let token: string | null;
    try {
      token = await deps.readDeviceToken();
    } catch {
      token = null;
    }
    if (!present(token)) return null;
    return { kind: 'device', token, operatorUserId: record.user_id.toLowerCase() };
  };
}
