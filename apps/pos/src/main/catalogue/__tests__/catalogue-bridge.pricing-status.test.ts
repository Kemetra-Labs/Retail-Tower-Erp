/** RTV-20 — `catalogue.pricingStatus`, and the price check a manual refresh asks for. */
import { describe, expect, it, vi } from 'vitest';

import type { PricingStatus } from '../../../shared/catalogue/pricing-status.js';
import { createCatalogueBridge } from '../catalogue-bridge.js';
import type { OperatorSessionForCatalogue } from '../require-catalogue-session.js';

const SESSION: OperatorSessionForCatalogue = {
  role: 'cashier',
  operator_id: 'op-1',
  operator_session_id: 'sess-1',
  tenant_id: 'tenant-A',
  branch_id: 'branch-1',
};
const STATUS: PricingStatus = {
  notice: 'ageing',
  last_check_at: '2026-12-24T10:00:00.000Z',
  checked: true,
  offline_mode: 'allow_cached',
  clock_state: 'anchored',
  clock_repair: null,
  applied: { revision: 3, epoch: 0 },
  failure: null,
};

describe('catalogue.pricingStatus', () => {
  it('answers for the session tenant, and refuses without a session', async () => {
    let session: OperatorSessionForCatalogue | null = SESSION;
    const pricingStatus = vi.fn(() => STATUS);
    const bridge = createCatalogueBridge({ getCurrentSession: () => session, pricingStatus });
    expect(await bridge.pricingStatus()).toEqual({ kind: 'ok', status: STATUS });
    expect(pricingStatus).toHaveBeenCalledWith('tenant-A');
    session = null;
    expect(await bridge.pricingStatus()).toEqual({ kind: 'refused', reason: 'no_session' });
    expect(pricingStatus).toHaveBeenCalledTimes(1);
  });

  it('has nothing to say where no price list is wired', async () => {
    const bridge = createCatalogueBridge({ getCurrentSession: () => SESSION });
    expect(await bridge.pricingStatus()).toEqual({ kind: 'ok', status: null });
  });
});

describe('catalogue.repairPriceClock', () => {
  it('is answered by the clock repair, and is not needed where none is wired', async () => {
    const repairPriceClock = vi.fn(() => Promise.resolve({ kind: 'ok' as const }));
    const getCurrentSession = (): OperatorSessionForCatalogue => SESSION;
    const wired = createCatalogueBridge({ getCurrentSession, repairPriceClock });
    const seen = { till_at: '2026-12-25T00:00:00.000Z', server_at: '2026-12-24T00:00:00.000Z' };
    expect(await wired.repairPriceClock(seen)).toEqual({ kind: 'ok' });
    expect(repairPriceClock).toHaveBeenCalledWith(seen);
    expect(await createCatalogueBridge({ getCurrentSession }).repairPriceClock(seen)).toEqual({
      kind: 'refused',
      reason: 'not_needed',
    });
  });
});

describe('catalogue.refresh and the price list', () => {
  it('asks for a check whatever the catalogue does, but only with a session', async () => {
    let session: OperatorSessionForCatalogue | null = SESSION;
    const onRefresh = vi.fn();
    const bridge = createCatalogueBridge({ getCurrentSession: () => session, onRefresh });
    await bridge.refresh({});
    expect(onRefresh).toHaveBeenCalledTimes(1);
    session = null;
    await bridge.refresh({});
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
