import { describe, expect, it } from 'vitest';

import {
  createTrackedLineCredentialResolver,
  type TrackedLineCredentialDeps,
} from '../tracked-line-credential.js';

const USER = '0192F5A2-3B4C-7D8E-9F01-0000000000F1';

type SessionRecord = ReturnType<TrackedLineCredentialDeps['getSessionRecord']>;

function resolver(
  record: SessionRecord,
  token: () => Promise<string | null> = () => Promise.resolve('dev'),
) {
  return createTrackedLineCredentialResolver({
    getSessionRecord: () => record,
    getEnvelope: (id) => (id === 'bs-1' ? 'env-token' : null),
    readDeviceToken: token,
  });
}

const CASHIER = {
  role: 'cashier' as const,
  backend_session_id: 'bs-1',
  admission_id: 'adm-1',
  user_id: USER,
};

describe('tracked-line credential', () => {
  it('gives a manager the envelope', async () => {
    expect(await resolver({ ...CASHIER, role: 'manager' })()).toEqual({
      kind: 'envelope',
      token: 'env-token',
    });
  });

  it('gives an admin nothing when no envelope is held', async () => {
    expect(await resolver({ ...CASHIER, role: 'admin', backend_session_id: 'other' })()).toBeNull();
  });

  it('gives a cashier the device token and their own lower-case user id', async () => {
    expect(await resolver(CASHIER)()).toEqual({
      kind: 'device',
      token: 'dev',
      operatorUserId: USER.toLowerCase(),
    });
  });

  it.each([
    ['no admission', { role: 'cashier' as const, backend_session_id: 'bs-1', user_id: USER }],
    ['no user id', { role: 'cashier' as const, backend_session_id: 'bs-1', admission_id: 'adm-1' }],
  ])('gives a cashier with %s nothing', async (_name, record) => {
    expect(await resolver(record)()).toBeNull();
  });

  it('gives nothing without a session or a device token', async () => {
    expect(await resolver(null)()).toBeNull();
    expect(await resolver(CASHIER, () => Promise.resolve(null))()).toBeNull();
    expect(await resolver(CASHIER, () => Promise.reject(new Error('locked')))()).toBeNull();
  });
});
