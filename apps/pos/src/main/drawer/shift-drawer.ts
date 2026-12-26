/**
 * RTV-154 — opens the drawer for shift work: the opening float, a cash in, a cash out and the
 * closing count. Each opening has its reason and is recorded in the local audit with who and when.
 * There is no opening without one (a no-sale button needs its own permission decision).
 *
 * It never fails the shift action: that is already recorded when this runs. A till with no drawer
 * answers `no_drawer` and records nothing.
 *
 * The closing count opens the drawer before anything is recorded, so it is allowed once per shift
 * (a failed opening may be tried again).
 */
import type { AuditEvent } from '../../shared/audit/event-shape.js';
import type { ShiftDrawerPurpose } from '../../shared/audit/payload-schemas.js';
import type { ShiftDrawerOutcome } from '../../shared/shift-cashup/types.js';
import type { DatabaseHandle } from '../db/client.js';
import type { DrawerKickTransport } from './drawer-kick-transport.js';

/** Who is at the till. */
interface ShiftDrawerActor {
  operator_id: string;
  operator_session_id: string;
  tenant_id: string;
  branch_id: string;
  terminal_id: string;
}

export interface ShiftDrawerDeps {
  db: DatabaseHandle;
  transport: DrawerKickTransport;
  hasDrawer: () => boolean;
  /** The live operator session on the paired terminal, or null. */
  actor: () => ShiftDrawerActor | null;
  audit: (event: AuditEvent) => void;
  now: () => string;
  newEventId: () => string;
  logger?: { warn(payload: Record<string, unknown>, message: string): void };
}

export interface ShiftDrawerRequest {
  purpose: ShiftDrawerPurpose;
  shiftId: string;
  movementId?: string;
}

export interface ShiftDrawer {
  hasDrawer(): boolean;
  open(request: ShiftDrawerRequest): Promise<ShiftDrawerOutcome>;
}

export function createShiftDrawer(deps: ShiftDrawerDeps): ShiftDrawer {
  /** Closing counts being sent now; a second request takes the same answer. */
  const counting = new Map<string, Promise<ShiftDrawerOutcome>>();
  /** Closing counts opened in this run, even if their audit was not written. */
  const counted = new Set<string>();

  const openedForCount = (shiftId: string): boolean =>
    (
      deps.db.prepare(
        `SELECT 1 AS found FROM audit_events
          WHERE shift_id = ? AND action_category = 'shift.drawer.opened'
            AND json_extract(payload, '$.purpose') = 'closing_count'
          LIMIT 1`,
      ) as { get(...params: unknown[]): unknown }
    ).get(shiftId) !== undefined;

  function record(
    actor: ShiftDrawerActor,
    request: ShiftDrawerRequest,
    failureReason: string | null,
  ): void {
    try {
      deps.audit({
        event_id: deps.newEventId(),
        tenant_id: actor.tenant_id,
        branch_id: actor.branch_id,
        originating_terminal_id: actor.terminal_id,
        acting_operator_id: actor.operator_id,
        session_id: actor.operator_session_id,
        shift_id: request.shiftId,
        action_category: failureReason === null ? 'shift.drawer.opened' : 'shift.drawer.failed',
        created_at: deps.now(),
        approving_supervisor_id: null,
        payload: {
          purpose: request.purpose,
          ...(request.movementId === undefined ? {} : { movement_id: request.movementId }),
          ...(failureReason === null ? {} : { failure_reason: failureReason }),
        },
      });
    } catch (error) {
      deps.logger?.warn(
        { err_name: error instanceof Error ? error.name : typeof error },
        'shift_drawer:audit_failed',
      );
    }
  }

  async function send(
    actor: ShiftDrawerActor,
    request: ShiftDrawerRequest,
  ): Promise<ShiftDrawerOutcome> {
    const result = await deps.transport.kick().catch(() => ({
      ok: false as const,
      failure_reason: 'os_error' as const,
    }));
    if (!result.ok && result.failure_reason === 'no_drawer_configured') return 'no_drawer';
    record(actor, request, result.ok ? null : result.failure_reason);
    return result.ok ? 'opened' : 'failed';
  }

  async function openCount(
    actor: ShiftDrawerActor,
    request: ShiftDrawerRequest,
  ): Promise<ShiftDrawerOutcome> {
    const running = counting.get(request.shiftId);
    if (running !== undefined) return running;
    if (counted.has(request.shiftId) || openedForCount(request.shiftId)) return 'already_opened';
    const next = send(actor, request).finally(() => {
      counting.delete(request.shiftId);
    });
    counting.set(request.shiftId, next);
    const outcome = await next;
    if (outcome === 'opened') counted.add(request.shiftId);
    return outcome;
  }

  return {
    hasDrawer: () => deps.hasDrawer(),
    async open(request) {
      try {
        const actor = deps.actor();
        if (actor === null || !deps.hasDrawer()) return 'no_drawer';
        return await (request.purpose === 'closing_count'
          ? openCount(actor, request)
          : send(actor, request));
      } catch {
        return 'failed';
      }
    },
  };
}
