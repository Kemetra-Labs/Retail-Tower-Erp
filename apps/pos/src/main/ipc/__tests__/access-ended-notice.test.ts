import { describe, expect, it } from 'vitest';
import type { IpcMain } from 'electron';

import { ACCESS_ENDED_NOTICE_IPC_CHANNELS } from '../../../shared/operator/channels.js';
import { registerAccessEndedNoticeHandlers } from '../access-ended-notice.js';
import { createAccessEndedNotice } from '../../operator/access-ended-notice.js';
import { SessionManager } from '../../operator/session-manager.js';

/**
 * RT-1622 (owner decision 2) — the main-held "access ended" notice and its two
 * zero-argument channels: the renderer reads it on operator selection and
 * dismisses it. The view names nothing: no operator, no cause.
 */

function wire() {
  const sessions = new SessionManager();
  const notice = createAccessEndedNotice(sessions);
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipcMain = {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
      handlers.set(channel, fn);
    },
  } as unknown as IpcMain;
  registerAccessEndedNoticeHandlers(ipcMain, { notice });
  const call = (channel: string, ...args: unknown[]): unknown =>
    handlers.get(channel)?.({}, ...args);
  return { sessions, notice, handlers, call };
}

function signIn(sessions: SessionManager, operator_id: string) {
  return sessions.create({
    operator_id,
    display_name: 'Mona',
    role: 'cashier',
    tenant_id: 't1',
    branch_id: 'b1',
    backend_session_id: '',
  });
}

describe('access-ended notice IPC (RT-1622)', () => {
  it('registers exactly the get and dismiss channels', () => {
    const w = wire();
    expect([...w.handlers.keys()]).toEqual([
      ACCESS_ENDED_NOTICE_IPC_CHANNELS.GET,
      ACCESS_ENDED_NOTICE_IPC_CHANNELS.DISMISS,
    ]);
    expect(ACCESS_ENDED_NOTICE_IPC_CHANNELS).toEqual({
      GET: 'operator:get-access-ended-notice',
      DISMISS: 'operator:dismiss-access-ended-notice',
    });
  });

  it('nothing raised → null', () => {
    expect(wire().call(ACCESS_ENDED_NOTICE_IPC_CHANNELS.GET)).toBeNull();
  });

  it('raised → { kind: access_ended } only, never the operator; it stays until dismissed', () => {
    const w = wire();
    w.notice.raise('user_clerk_secret');
    const view = w.call(ACCESS_ENDED_NOTICE_IPC_CHANNELS.GET);
    expect(view).toEqual({ kind: 'access_ended' });
    expect(JSON.stringify(view)).not.toContain('user_clerk_secret');
    expect(w.call(ACCESS_ENDED_NOTICE_IPC_CHANNELS.GET)).toEqual({ kind: 'access_ended' });
    expect(w.call(ACCESS_ENDED_NOTICE_IPC_CHANNELS.DISMISS)).toBeUndefined();
    expect(w.call(ACCESS_ENDED_NOTICE_IPC_CHANNELS.GET)).toBeNull();
  });

  it('dismiss ignores any renderer argument and is idempotent', () => {
    const w = wire();
    w.notice.raise('user_clerk_1');
    w.call(ACCESS_ENDED_NOTICE_IPC_CHANNELS.DISMISS, { operator_id: 'x' });
    w.call(ACCESS_ENDED_NOTICE_IPC_CHANNELS.DISMISS);
    expect(w.call(ACCESS_ENDED_NOTICE_IPC_CHANNELS.GET)).toBeNull();
  });

  it('any next session start clears it, so the next operator never inherits it', () => {
    const w = wire();
    w.notice.raise('user_clerk_1');
    signIn(w.sessions, 'user_clerk_2');
    expect(w.call(ACCESS_ENDED_NOTICE_IPC_CHANNELS.GET)).toBeNull();
  });
});
