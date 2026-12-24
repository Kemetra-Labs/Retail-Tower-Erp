/**
 * RTV-101 — may a close that names its void cash be sent yet?
 *
 * The close's bytes are fixed when it is recorded, perhaps offline, and always carry
 * `cashVoidPayouts` and `cashVoidExceptions`. A Backend-Core below
 * `pos_contract_revision` {@link VOID_CASH_MIN_REVISION} refuses the unknown fields (400), which
 * would dead-letter the close and block every later shift fact. So the close waits, with no time
 * bound, until this till knows its Backend-Core takes them. It knows from either:
 *
 *   • the last revision a heartbeat reply carried in this app run. A failing heartbeat never lowers
 *     it. A rolled-back Backend-Core closes the gate only from its next readable reply, and a close
 *     sent before that is refused for good: Backend-Core must not go below that revision once
 *     tills with this build are in use (`docs/architecture/current.md`);
 *   • with no reply in this run yet, an earlier close of this terminal that carried the fields and
 *     was accepted: the outbox is append-only, so this survives a restart without a new table.
 *
 * A close recorded by an older build does not carry the fields and never waits here.
 */
import type { DatabaseHandle } from '../db/client.js';
import type { ShiftScope } from './shift-cashup-repo.js';

/** The first `pos_contract_revision` whose `closeShift` takes the void cash lists. */
export const VOID_CASH_MIN_REVISION = 6;

/** True when a stored close body names its void cash. */
export function carriesVoidCash(requestBody: string): boolean {
  const body: unknown = JSON.parse(requestBody);
  return typeof body === 'object' && body !== null && Object.hasOwn(body, 'cashVoidPayouts');
}

const ACCEPTED_BEFORE_SQL = `
  SELECT 1 AS found
  FROM shift_sync_outbox o JOIN shift_sync_state s ON s.seq = o.seq
  WHERE o.tenant_id = ? AND o.branch_id = ? AND o.terminal_id = ?
    AND o.fact_kind = 'close' AND s.sync_status = 'synced'
    AND json_type(o.request_body, '$.cashVoidPayouts') = 'array'
  LIMIT 1`;

/** Whether Backend-Core is known to take the void cash lists from this terminal. */
export type VoidCashAccepted = (scope: ShiftScope) => boolean;

export function createVoidCashAccepted(deps: {
  db: DatabaseHandle;
  /** The last revision a heartbeat reply carried in this app run; null before the first. */
  lastRevision: () => number | null;
}): VoidCashAccepted {
  return (scope) => {
    const revision = deps.lastRevision();
    if (revision !== null) return revision >= VOID_CASH_MIN_REVISION;
    const statement = deps.db.prepare(ACCEPTED_BEFORE_SQL) as {
      get(...params: unknown[]): unknown;
    };
    return statement.get(scope.tenantId, scope.branchId, scope.terminalId) !== undefined;
  };
}
