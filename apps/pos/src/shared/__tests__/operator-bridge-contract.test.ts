import { describe, it, expectTypeOf } from 'vitest';

import type {
  OperatorBridgeAPI,
  OperatorSessionBridgeView,
  CancelTakeoverRequest,
  CancelTakeoverResponse,
  ConfirmTakeoverRequest,
  ConfirmTakeoverResponse,
  ForceCloseShiftRequest,
  ForceCloseShiftResponse,
  ListBranchRosterResponse,
  ListCashierPinStatusResponse,
  CashierPinStatus,
  ListStuckShiftsResponse,
  ProvisionCashierPinRequest,
  ProvisionCashierPinResponse,
  ResetCashierPinRequest,
  ResetCashierPinResponse,
  SignInRequest,
  SignInResponse,
  SignInSuccessResponse,
  SignOutResponse,
  TakeoverRequiredResponse,
  UnlockCashierRequest,
  UnlockCashierResponse,
  UnlockSessionRequest,
  UnlockSessionResponse,
  LockStateView,
  ResolveConflictRequest,
  ResolveConflictResponse,
  SessionStateEvent,
  AccessEndedNoticeView,
} from '../bridge-api.js';
import type { OperatorRefusal } from '../audit/event-shape.js';

/**
 * 004-operator-session T008 — bridge contract test (manager/admin
 * paths only at S1).
 *
 * Type-only assertion that the `operator.*` namespace exposed by the
 * preload bridge matches the contract in
 * `specs/004-operator-session/contracts/bridge-api.md` for the calls
 * S1 actually wires. Cashier paths, takeover-confirm, roster,
 * audit-event-emit, and PIN management are §A1-gated and intentionally
 * absent — they land with their slices.
 */

describe('operator bridge typed surface (T008)', () => {
  it('operator namespace has the approved implemented method set', () => {
    expectTypeOf<keyof OperatorBridgeAPI>().toEqualTypeOf<
      | 'signIn'
      | 'signOut'
      | 'getCurrentSession'
      | '_reportActivity'
      | 'listBranchRoster'
      | 'confirmTakeover'
      | 'cancelTakeover'
      | 'resetCashierPin'
      | 'provisionCashierPin'
      | 'unlockCashier'
      | 'forceCloseShift'
      | 'listStuckShifts'
      | 'dismissShiftClosedNotice'
      // RT-117 (RT-116 §7.2) — inactivity lock
      | 'unlockSession'
      | 'getLockState'
      | 'onSessionStateChanged'
      // RT-352 (RT-116 §7.2) — held-cart resume
      | 'getResumeState'
      // RT-358 (RT-247 D-A1) — in-place manager re-auth
      | 'reauthenticate'
      // RT-424 (RT-251 doc 19) — manager-only cashier PIN status
      | 'listCashierPinStatus'
      // RT-309 D9 (10763 D9) — the authority-conflict lock's two actions
      | 'resolveConflict'
      // RT-1622 (owner decision 2) — the access-ended notice on operator selection
      | 'getAccessEndedNotice'
      | 'dismissAccessEndedNotice'
    >();
  });

  it('RT-1622: the access-ended notice read and dismiss take no arguments; the view names nothing', () => {
    type Get = NonNullable<OperatorBridgeAPI['getAccessEndedNotice']>;
    type Dismiss = NonNullable<OperatorBridgeAPI['dismissAccessEndedNotice']>;
    expectTypeOf<Parameters<Get>>().toEqualTypeOf<[]>();
    expectTypeOf<Awaited<ReturnType<Get>>>().toEqualTypeOf<AccessEndedNoticeView | null>();
    expectTypeOf<AccessEndedNoticeView>().toEqualTypeOf<{ kind: 'access_ended' }>();
    expectTypeOf<Parameters<Dismiss>>().toEqualTypeOf<[]>();
    expectTypeOf<Awaited<ReturnType<Dismiss>>>().toBeVoid();
  });

  it('RT-309 D9: resolveConflict takes {action, pin} and answers resolved, the takeover 429 or a refusal', () => {
    type Resolve = NonNullable<OperatorBridgeAPI['resolveConflict']>;
    expectTypeOf<Parameters<Resolve>[0]>().toEqualTypeOf<ResolveConflictRequest>();
    expectTypeOf<ResolveConflictRequest>().toEqualTypeOf<{
      action: 'take_over_here' | 'end_here';
      pin: string;
    }>();
    expectTypeOf<Awaited<ReturnType<Resolve>>>().toEqualTypeOf<ResolveConflictResponse>();
    expectTypeOf<ResolveConflictResponse>().toEqualTypeOf<
      | { kind: 'resolved'; action: 'take_over_here' | 'end_here' }
      | { kind: 'takeover_rate_limited' }
      | OperatorRefusal
    >();
  });

  it('signIn accepts manager_admin request and resolves to discriminated union', () => {
    expectTypeOf<Parameters<OperatorBridgeAPI['signIn']>[0]>().toEqualTypeOf<SignInRequest>();
    expectTypeOf<
      Awaited<ReturnType<OperatorBridgeAPI['signIn']>>
    >().toEqualTypeOf<SignInResponse>();
  });

  it('SignInResponse is the closed union of success | takeover | refusal', () => {
    expectTypeOf<SignInResponse>().toEqualTypeOf<
      SignInSuccessResponse | TakeoverRequiredResponse | OperatorRefusal
    >();
  });

  it('signOut takes no arguments and resolves to SignOutResponse', () => {
    expectTypeOf<Parameters<OperatorBridgeAPI['signOut']>>().toEqualTypeOf<[]>();
    expectTypeOf<
      Awaited<ReturnType<OperatorBridgeAPI['signOut']>>
    >().toEqualTypeOf<SignOutResponse>();
  });

  it('getCurrentSession resolves to OperatorSessionBridgeView | null', () => {
    expectTypeOf<
      Awaited<ReturnType<OperatorBridgeAPI['getCurrentSession']>>
    >().toEqualTypeOf<OperatorSessionBridgeView | null>();
  });

  it('S5 bridge methods match the documented request and response contracts', () => {
    expectTypeOf<Parameters<OperatorBridgeAPI['listBranchRoster']>>().toEqualTypeOf<[]>();
    expectTypeOf<
      Awaited<ReturnType<OperatorBridgeAPI['listBranchRoster']>>
    >().toEqualTypeOf<ListBranchRosterResponse>();

    expectTypeOf<
      Parameters<OperatorBridgeAPI['confirmTakeover']>[0]
    >().toEqualTypeOf<ConfirmTakeoverRequest>();
    expectTypeOf<Awaited<ReturnType<OperatorBridgeAPI['confirmTakeover']>>>().toEqualTypeOf<
      ConfirmTakeoverResponse | OperatorRefusal
    >();

    expectTypeOf<
      Parameters<OperatorBridgeAPI['cancelTakeover']>[0]
    >().toEqualTypeOf<CancelTakeoverRequest>();
    expectTypeOf<
      Awaited<ReturnType<OperatorBridgeAPI['cancelTakeover']>>
    >().toEqualTypeOf<CancelTakeoverResponse>();

    expectTypeOf<
      Parameters<OperatorBridgeAPI['forceCloseShift']>[0]
    >().toEqualTypeOf<ForceCloseShiftRequest>();
    expectTypeOf<Awaited<ReturnType<OperatorBridgeAPI['forceCloseShift']>>>().toEqualTypeOf<
      ForceCloseShiftResponse | OperatorRefusal
    >();

    expectTypeOf<Parameters<OperatorBridgeAPI['listStuckShifts']>>().toEqualTypeOf<[]>();
    expectTypeOf<
      Awaited<ReturnType<OperatorBridgeAPI['listStuckShifts']>>
    >().toEqualTypeOf<ListStuckShiftsResponse>();

    expectTypeOf<Parameters<OperatorBridgeAPI['dismissShiftClosedNotice']>>().toEqualTypeOf<[]>();
    expectTypeOf<Awaited<ReturnType<OperatorBridgeAPI['dismissShiftClosedNotice']>>>().toBeVoid();

    expectTypeOf<
      Parameters<OperatorBridgeAPI['resetCashierPin']>[0]
    >().toEqualTypeOf<ResetCashierPinRequest>();
    expectTypeOf<Awaited<ReturnType<OperatorBridgeAPI['resetCashierPin']>>>().toEqualTypeOf<
      ResetCashierPinResponse | OperatorRefusal
    >();

    expectTypeOf<
      Parameters<OperatorBridgeAPI['provisionCashierPin']>[0]
    >().toEqualTypeOf<ProvisionCashierPinRequest>();
    expectTypeOf<Awaited<ReturnType<OperatorBridgeAPI['provisionCashierPin']>>>().toEqualTypeOf<
      ProvisionCashierPinResponse | OperatorRefusal
    >();

    expectTypeOf<
      Parameters<OperatorBridgeAPI['unlockCashier']>[0]
    >().toEqualTypeOf<UnlockCashierRequest>();
    expectTypeOf<Awaited<ReturnType<OperatorBridgeAPI['unlockCashier']>>>().toEqualTypeOf<
      UnlockCashierResponse | OperatorRefusal
    >();
  });

  it('operator namespace has no audit-write method (renderer cannot write audit rows)', () => {
    // The renderer once had `emitAuditEvent` / `_emitAuditEventSmoke`, which let it forge
    // audit rows (any approving supervisor) or pre-plant an event_id that suppressed a
    // genuine main-side audit. Audit rows are written by main only.
    expectTypeOf<OperatorBridgeAPI>().not.toHaveProperty('emitAuditEvent');
    expectTypeOf<OperatorBridgeAPI>().not.toHaveProperty('_emitAuditEventSmoke');
  });

  it('OperatorSessionBridgeView omits credential / token fields', () => {
    type Keys = keyof OperatorSessionBridgeView;
    expectTypeOf<Keys>().toEqualTypeOf<
      'id' | 'operator_id' | 'display_name' | 'role' | 'tenant_id' | 'branch_id' | 'started_at'
    >();
  });

  it('TakeoverRequiredResponse carries capability token but no identifying detail (FR-013)', () => {
    type Keys = keyof TakeoverRequiredResponse;
    // Only `kind` + `pending_takeover_id` — no terminal label, no timestamp, no operator id.
    expectTypeOf<Keys>().toEqualTypeOf<'kind' | 'pending_takeover_id'>();
  });

  // RT-117 (RT-116 §2.4, §7.2) — inactivity lock surface.
  it('unlockSession takes UnlockSessionRequest and resolves to UnlockSessionResponse', () => {
    expectTypeOf<
      Parameters<OperatorBridgeAPI['unlockSession']>[0]
    >().toEqualTypeOf<UnlockSessionRequest>();
    expectTypeOf<
      Awaited<ReturnType<OperatorBridgeAPI['unlockSession']>>
    >().toEqualTypeOf<UnlockSessionResponse>();
  });

  it('RT-424: listCashierPinStatus takes no arguments and resolves to the closed union', () => {
    type Method = NonNullable<OperatorBridgeAPI['listCashierPinStatus']>;
    expectTypeOf<Parameters<Method>>().toEqualTypeOf<[]>();
    expectTypeOf<Awaited<ReturnType<Method>>>().toEqualTypeOf<ListCashierPinStatusResponse>();
    expectTypeOf<ListCashierPinStatusResponse>().toEqualTypeOf<
      | { kind: 'cashiers'; cashiers: CashierPinStatus[] }
      | {
          kind: 'refused';
          category: 'not_signed_in' | 'role_mismatch' | 'no_connection' | 'invalid_input';
        }
    >();
    expectTypeOf<keyof CashierPinStatus>().toEqualTypeOf<
      'id' | 'display_name' | 'pin' | 'locked_until'
    >();
    expectTypeOf<CashierPinStatus['pin']>().toEqualTypeOf<'no_pin' | 'ready' | 'locked'>();
  });

  it('getLockState takes no arguments and resolves to LockStateView', () => {
    expectTypeOf<Parameters<OperatorBridgeAPI['getLockState']>>().toEqualTypeOf<[]>();
    expectTypeOf<
      Awaited<ReturnType<OperatorBridgeAPI['getLockState']>>
    >().toEqualTypeOf<LockStateView>();
  });

  it('onSessionStateChanged delivers SessionStateEvent and returns an unsubscribe', () => {
    expectTypeOf<Parameters<OperatorBridgeAPI['onSessionStateChanged']>[0]>().toEqualTypeOf<
      (event: SessionStateEvent) => void
    >();
    expectTypeOf<ReturnType<OperatorBridgeAPI['onSessionStateChanged']>>().toEqualTypeOf<
      () => void
    >();
  });
});
