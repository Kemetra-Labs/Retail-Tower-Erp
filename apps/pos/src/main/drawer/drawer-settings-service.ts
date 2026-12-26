/**
 * RTV-154 — "this till has a cash drawer" and its test opening, for a signed-in manager or admin
 * only: a test opening is an opening without a sale, so a cashier cannot send one.
 *
 * Each change and each test is recorded in the local audit; the setting and its audit are written
 * in one transaction.
 */
import type { Logger } from 'pino';

import type { AuditEvent } from '../../shared/audit/event-shape.js';
import type { Role } from '../../shared/operator/role.js';
import type {
  DrawerGetResponse,
  DrawerSetResponse,
  DrawerTestResponse,
  PrinterRefused,
} from '../../shared/printer/types.js';
import type { DrawerKickTransport } from './drawer-kick-transport.js';
import type { DrawerSettingRepository } from './drawer-setting-repository.js';

interface DrawerSettingsSession {
  operator_id: string;
  operator_session_id: string;
  tenant_id: string;
  branch_id: string;
  terminal_id: string;
  role: Role;
}

export interface DrawerSettingsServiceDeps {
  getSession: () => DrawerSettingsSession | null;
  isSessionLocked: () => boolean;
  repo: DrawerSettingRepository;
  transport: DrawerKickTransport;
  audit: { emit(event: AuditEvent): void };
  transaction: (fn: () => void) => void;
  now: () => string;
  newEventId: () => string;
  logger?: Pick<Logger, 'warn'>;
}

export interface DrawerSettingsService {
  get(): Promise<DrawerGetResponse>;
  set(request: { hasDrawer: boolean }): Promise<DrawerSetResponse>;
  test(): Promise<DrawerTestResponse>;
}

const refused = (reason: PrinterRefused['reason']): PrinterRefused => ({ kind: 'refused', reason });

export function createDrawerSettingsService(
  deps: DrawerSettingsServiceDeps,
): DrawerSettingsService {
  const gate = (): DrawerSettingsSession | PrinterRefused => {
    const session = deps.getSession();
    if (session === null) return refused('not_signed_in');
    if (deps.isSessionLocked()) return refused('session_locked');
    return session.role === 'manager' || session.role === 'admin'
      ? session
      : refused('not_manager');
  };

  const event = (
    session: DrawerSettingsSession,
    category: 'terminal.drawer.configured' | 'terminal.drawer.test_opened',
    payload: Record<string, unknown>,
  ): AuditEvent => ({
    event_id: deps.newEventId(),
    tenant_id: session.tenant_id,
    branch_id: session.branch_id,
    originating_terminal_id: session.terminal_id,
    acting_operator_id: session.operator_id,
    session_id: session.operator_session_id,
    shift_id: null,
    action_category: category,
    created_at: deps.now(),
    approving_supervisor_id: null,
    payload,
  });

  return {
    get() {
      const session = gate();
      if ('kind' in session) return Promise.resolve(session);
      return Promise.resolve({ kind: 'ok', hasDrawer: deps.repo.hasDrawer() });
    },

    set({ hasDrawer }) {
      const session = gate();
      if ('kind' in session) return Promise.resolve(session);
      if (deps.repo.hasDrawer() !== hasDrawer) {
        deps.transaction(() => {
          deps.repo.set(hasDrawer, { updatedAt: deps.now(), operatorId: session.operator_id });
          deps.audit.emit(event(session, 'terminal.drawer.configured', { has_drawer: hasDrawer }));
        });
      }
      return Promise.resolve({ kind: 'ok', hasDrawer });
    },

    async test() {
      const session = gate();
      if ('kind' in session) return session;
      const result = await deps.transport.kick();
      if (!result.ok && result.failure_reason === 'no_drawer_configured') {
        return refused('no_drawer');
      }
      try {
        deps.audit.emit(
          event(session, 'terminal.drawer.test_opened', {
            outcome: result.ok ? 'accepted' : 'failed',
            failure_reason: result.ok ? null : result.failure_reason,
          }),
        );
      } catch (err) {
        deps.logger?.warn(
          { err_name: err instanceof Error ? err.name : typeof err },
          'drawer_test:audit_failed',
        );
      }
      return result.ok ? { kind: 'accepted' } : { kind: 'failed' };
    },
  };
}
