/**
 * RTV-20 B5 (spec 043 §9.1) — the capture says how the till priced a sale from the price list:
 * `pricingProvenance` and `pricingCapture` on each such line, and `pricingContext` on the sale. A sale
 * priced from the catalogue is sent exactly as before.
 */
import { describe, expect, it } from 'vitest';

import { buildCapturePayload } from '../capture-payload.js';
import { toWireBody } from '../create-sale-sync-client.js';
import type { PosSalesSales } from '../../../shared/api-types.js';
import type { SaleRow } from '../../sales/repositories/sales.repository.js';
import type { SaleLinePricing } from '../../../shared/sales/sale-line-pricing.js';
import { nn } from './__helpers__/sales-sync-fixture.js';

type ContractRequest = PosSalesSales.components['schemas']['CaptureSaleRequest'];

const AT = Date.parse('2026-12-24T10:00:00.000Z');
const EVENT = '0a000000-0000-7000-8000-000000000001';

const pricing = (over: Partial<SaleLinePricing> = {}): SaleLinePricing => ({
  sourceScope: 'store',
  priceEventId: EVENT,
  priceKind: 'regular',
  pricingRevision: 3,
  timeBasisEpoch: 0,
  pricedAtMs: AT,
  pricedAtUpperMs: AT,
  stale: false,
  clockState: 'anchored',
  untrustedEpisode: null,
  ...over,
});

const CONTEXT = JSON.stringify({ offlineMode: 'allow_cached', lastCheckMs: AT - 60_000 });

function sale(priced: unknown[], context: string | null = CONTEXT): SaleRow {
  return {
    sale_id: 's-1',
    envelope_handoff_action_id: 'h-1',
    tenant_id: 't',
    branch_id: 'b',
    terminal_id: 'term',
    selling_operator_id: 'op',
    subtotal_minor: 1000 * priced.length,
    finalized_at: '2026-12-24T10:00:01.000Z',
    settled_at: '2026-12-24T10:00:00.000Z',
    pricing_context_json: context,
    lines_json: JSON.stringify(
      priced.map((p, i) => ({
        line_id: `l-${String(i)}`,
        item_ref: `p-${String(i)}`,
        display_name: 'Item',
        quantity: 1,
        unit_price_minor: 1000,
        line_subtotal_minor: 1000,
        note: null,
        ...(p === undefined ? {} : { pricing: p }),
      })),
    ),
  } as unknown as SaleRow;
}

const wire = (row: SaleRow): ContractRequest => toWireBody(buildCapturePayload(row), 'EGP');

describe('a sale priced from the price list, on the wire', () => {
  it('carries the provenance as served and the circumstances, per line', () => {
    expect(nn(wire(sale([pricing()])).lines[0])).toMatchObject({
      pricingProvenance: {
        origin: 'pricing',
        sourceScope: 'store',
        priceEventId: EVENT,
        priceKind: 'regular',
        pricingRevision: 3,
      },
      pricingCapture: {
        pricedAt: '2026-12-24T10:00:00.000Z',
        timeBasisEpoch: 0,
        stale: false,
        clockState: 'anchored',
        untrustedEpisode: null,
        pricedAtUpper: '2026-12-24T10:00:00.000Z',
      },
    });
  });

  it('aggregates the sale: newest revision, any stale line, the worst clock', () => {
    const body = wire(
      sale([
        pricing({ clockState: 'suspect', untrustedEpisode: 2, stale: true }),
        pricing({ pricingRevision: 5, clockState: 'unverified', untrustedEpisode: 3 }),
      ]),
    );
    expect(body.pricingContext).toEqual({
      appliedRevision: 5,
      stale: true,
      clockState: 'suspect',
      offlineMode: 'allow_cached',
      lastPricingCheckAt: '2026-12-24T09:59:00.000Z',
    });
  });

  it('is sent the same way on every retry', () => {
    const row = sale([pricing()]);
    expect(wire(row)).toEqual(wire(row));
  });

  it('adds nothing to a sale priced from the catalogue', () => {
    const body = wire(sale([undefined], null));
    expect('pricingContext' in body).toBe(false);
    expect(Object.keys(nn(body.lines[0]))).not.toContain('pricingCapture');
    expect(Object.keys(nn(body.lines[0]))).not.toContain('pricingProvenance');
  });

  it('leaves out an instant the server cannot read', () => {
    const body = wire(sale([pricing({ pricedAtUpperMs: Date.parse('+010000-01-01T00:00:00Z') })]));
    expect('pricingCapture' in nn(body.lines[0])).toBe(false);
  });

  it('leaves out evidence the server would refuse, and keeps the sale', () => {
    const body = wire(sale([pricing({ priceEventId: 'not-a-uuid' })]));
    expect('pricingCapture' in nn(body.lines[0])).toBe(false);
    expect('pricingContext' in body).toBe(false);
    expect(body.posTotal).toBe('10.00');
  });
});
