/**
 * The store a paired till belongs to, for the store-level read-downs (the shift
 * variance policy, RT-388; the receipt details, RTV-166).
 */
import type { PairingStore } from '../pairing/store.js';

export interface StoreScope {
  readonly tenantId: string;
  readonly branchId: string;
}

/** The current pairing's store; null while unpaired. */
export async function readStoreScope(
  pairingStore: Pick<PairingStore, 'getStatus'>,
): Promise<StoreScope | null> {
  const status = await pairingStore.getStatus();
  return status.kind === 'paired'
    ? { tenantId: status.tenant_id, branchId: status.branch_id }
    : null;
}

function sameStore(a: StoreScope | null, b: StoreScope): boolean {
  return a !== null && a.tenantId === b.tenantId && a.branchId === b.branchId;
}

export interface StoreReadDeps {
  /** The sendable device token; null unless paired and not revoked. */
  readDeviceToken: () => Promise<string | null>;
  getScope: () => Promise<StoreScope | null>;
}

/**
 * One device read for the paired store. Null when there is nothing to do: not
 * paired, no token, stopped, or the pairing changed while the answer was in flight.
 */
export async function readForStore<T>(
  deps: StoreReadDeps,
  isStopped: () => boolean,
  read: (scope: StoreScope, deviceToken: string) => Promise<T>,
): Promise<{ scope: StoreScope; outcome: T } | null> {
  const scope = await deps.getScope();
  const token = scope === null ? null : await deps.readDeviceToken();
  if (scope === null || token === null || isStopped()) return null;
  const outcome = await read(scope, token);
  const current = await deps.getScope();
  return isStopped() || !sameStore(current, scope) ? null : { scope, outcome };
}
